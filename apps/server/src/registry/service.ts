import type { Issue, Manifest } from "@atrium/contract";
import { audit } from "../audit.js";
import type { Database, Db } from "../db.js";
import { HttpError, hashManifest, now } from "../util.js";
import { fetchManifest, type FetchOptions } from "./fetch.js";
import { diffGrants, namesAtrium, needsApproval, type CategoryDiff } from "@atrium/contract";

type Row = Database["systems"];

export interface SystemView {
  id: string;
  name: string;
  version: string;
  description?: string;
  icon?: string;
  baseUrl: string;
  manifestUrl: string;
  status: Row["status"];
  registeredVia: Row["registered_via"];
  createdAt: string;
  lastCheckedAt: string;
  lastError: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  /** True when the current manifest asks for something not approved yet. */
  needsApproval: boolean;
  currentHash: string;
  approvedHash: string | null;
}

export interface SystemDetail extends SystemView {
  diff: CategoryDiff[];
  manifest: Manifest;
  approved: Manifest | null;
}

export class Registry {
  constructor(
    private db: Db,
    private fetchOptions: FetchOptions,
    /** This Atrium's public URL: a system must name it in `atriumUrls` to be registered and used. */
    private atriumUrl: string,
  ) {}

  /** Why a manifest may not be used by this Atrium, or undefined when its system names this Atrium. */
  private unconfirmed(m: Manifest): string | undefined {
    if (namesAtrium(m, this.atriumUrl)) return undefined;
    return `The system "${m.id}" does not name this Atrium (${this.atriumUrl}) in "atriumUrls". Only the system's operator can add it there (usually by setting ATRIUM_URL=${this.atriumUrl}), so nobody can attach a system to their Atrium without its owner's consent.`;
  }

  /** Adds a system by URL, or re-reads it if it is already registered from that URL. */
  async register(
    url: string,
    via: Row["registered_via"],
    actor: string,
    expectedId?: string,
  ): Promise<{ system: SystemDetail; created: boolean; warnings: Issue[] }> {
    const got = await fetchManifest(url, this.fetchOptions);
    if (!got.ok) {
      await audit(this.db, {
        actor,
        action: "system.register",
        outcome: "failure",
        details: { url, error: got.error },
      });
      throw new HttpError(422, got.error, got.issues);
    }
    const m = got.manifest;
    const refusal = this.unconfirmed(m);
    if (refusal) {
      await audit(this.db, {
        actor,
        action: "system.register",
        target: m.id,
        outcome: "failure",
        details: { url, error: "not confirmed by the system" },
      });
      throw new HttpError(403, refusal);
    }
    if (expectedId && m.id !== expectedId) {
      throw new HttpError(
        403,
        `This registration token belongs to the system "${expectedId}", not "${m.id}".`,
      );
    }
    const existing = await this.row(m.id);
    if (existing) {
      if (existing.manifest_url !== got.manifestUrl) {
        throw new HttpError(
          409,
          `A system with the id "${m.id}" is already registered from ${existing.manifest_url}. Remove it first, or give this system another id.`,
        );
      }
      await this.apply(existing, m, actor);
      return { system: await this.detail(m.id), created: false, warnings: got.warnings };
    }
    const t = now();
    await this.db
      .insertInto("systems")
      .values({
        id: m.id,
        manifest_url: got.manifestUrl,
        status: "pending",
        current_manifest: JSON.stringify(m),
        current_hash: hashManifest(m),
        approved_manifest: null,
        approved_hash: null,
        approved_at: null,
        approved_by: null,
        last_checked_at: t,
        last_error: null,
        registered_via: via,
        created_at: t,
      })
      .execute();
    await audit(this.db, {
      actor,
      action: "system.register",
      target: m.id,
      details: { url: got.manifestUrl, via },
    });
    return { system: await this.detail(m.id), created: true, warnings: got.warnings };
  }

  /** Re-reads one system's manifest. Errors are recorded; the approved manifest stays in use. */
  async refresh(id: string, actor = "atrium"): Promise<SystemDetail> {
    const row = await this.mustRow(id);
    const got = await fetchManifest(row.manifest_url, this.fetchOptions);
    if (!got.ok) {
      await this.db
        .updateTable("systems")
        .set({ last_checked_at: now(), last_error: got.error })
        .where("id", "=", id)
        .execute();
    } else if (got.manifest.id !== id) {
      const error = `The manifest at ${row.manifest_url} now says its id is "${got.manifest.id}". An id never changes; the last approved manifest stays in use.`;
      await this.db
        .updateTable("systems")
        .set({ last_checked_at: now(), last_error: error })
        .where("id", "=", id)
        .execute();
    } else if (this.unconfirmed(got.manifest)) {
      // The system withdrew its consent: stop using it at once. It comes back only once it names this Atrium again.
      const error = this.unconfirmed(got.manifest)!;
      await this.db
        .updateTable("systems")
        .set({
          current_manifest: JSON.stringify(got.manifest),
          current_hash: hashManifest(got.manifest),
          last_checked_at: now(),
          last_error: error,
          status: row.status === "pending" ? "pending" : "disabled",
        })
        .where("id", "=", id)
        .execute();
      if (row.status === "active") {
        await audit(this.db, {
          actor,
          action: "system.withdrawn",
          target: id,
          details: { reason: "atriumUrls no longer names this Atrium" },
        });
      }
    } else {
      await this.apply(row, got.manifest, actor);
    }
    return this.detail(id);
  }

  async refreshAll(): Promise<void> {
    const rows = await this.db.selectFrom("systems").select("id").where("status", "!=", "disabled").execute();
    for (const { id } of rows) {
      try {
        await this.refresh(id);
      } catch {
        // recorded per system
      }
    }
  }

  /** Approves the manifest the admin looked at, identified by its hash. */
  async approve(id: string, hash: string, actor: string): Promise<SystemDetail> {
    const row = await this.mustRow(id);
    if (row.current_hash !== hash) {
      throw new HttpError(
        409,
        "The manifest changed after you opened it. Review the current request and approve again.",
      );
    }
    const refusal = this.unconfirmed(JSON.parse(row.current_manifest) as Manifest);
    if (refusal) throw new HttpError(403, refusal);
    const t = now();
    await this.db
      .updateTable("systems")
      .set({
        approved_manifest: row.current_manifest,
        approved_hash: row.current_hash,
        approved_at: t,
        approved_by: actor,
        status: row.status === "pending" ? "active" : row.status,
      })
      .where("id", "=", id)
      .execute();
    const diff = diffGrants(parse(row.approved_manifest), JSON.parse(row.current_manifest) as Manifest);
    await audit(this.db, {
      actor,
      action: row.approved_hash ? "system.approve-change" : "system.approve",
      target: id,
      details: { hash, granted: diff.flatMap((d) => d.added.map((a) => `${d.category}: ${a.key}`)) },
    });
    return this.detail(id);
  }

  async setStatus(id: string, status: "active" | "disabled", actor: string): Promise<SystemDetail> {
    const row = await this.mustRow(id);
    if (status === "active" && !row.approved_manifest) {
      throw new HttpError(409, `"${id}" has never been approved. Approve it to make it active.`);
    }
    if (status === "active") {
      const refusal = this.unconfirmed(JSON.parse(row.current_manifest) as Manifest);
      if (refusal) throw new HttpError(403, refusal);
    }
    await this.db.updateTable("systems").set({ status }).where("id", "=", id).execute();
    await audit(this.db, {
      actor,
      action: status === "active" ? "system.enable" : "system.disable",
      target: id,
    });
    return this.detail(id);
  }

  async remove(id: string, actor: string): Promise<void> {
    await this.mustRow(id);
    await this.db.deleteFrom("systems").where("id", "=", id).execute();
    await this.db
      .updateTable("registration_tokens")
      .set({ system_id: null })
      .where("system_id", "=", id)
      .execute();
    await audit(this.db, { actor, action: "system.remove", target: id });
  }

  async list(): Promise<SystemView[]> {
    const rows = await this.db.selectFrom("systems").selectAll().orderBy("id").execute();
    return rows.map((r) => view(r));
  }

  async detail(id: string): Promise<SystemDetail> {
    const row = await this.mustRow(id);
    const manifest = JSON.parse(row.current_manifest) as Manifest;
    const approved = parse(row.approved_manifest);
    return { ...view(row), diff: diffGrants(approved, manifest), manifest, approved };
  }

  /** The approved manifests of active systems: what the rest of Atrium works with. */
  async activeManifests(): Promise<Manifest[]> {
    const rows = await this.db
      .selectFrom("systems")
      .select(["approved_manifest", "current_manifest"])
      .where("status", "=", "active")
      .orderBy("id")
      .execute();
    return rows.map((r) =>
      withCosmetics(JSON.parse(r.approved_manifest!) as Manifest, JSON.parse(r.current_manifest) as Manifest),
    );
  }

  /** The approved manifest of one active system, or null. */
  async activeManifest(id: string): Promise<Manifest | null> {
    const r = await this.db
      .selectFrom("systems")
      .select(["approved_manifest", "current_manifest"])
      .where("id", "=", id)
      .where("status", "=", "active")
      .executeTakeFirst();
    return r
      ? withCosmetics(
          JSON.parse(r.approved_manifest!) as Manifest,
          JSON.parse(r.current_manifest) as Manifest,
        )
      : null;
  }

  private async apply(row: Row, m: Manifest, actor: string) {
    const hash = hashManifest(m);
    const update: Partial<Row> = {
      current_manifest: JSON.stringify(m),
      current_hash: hash,
      last_checked_at: now(),
      last_error: null,
    };
    const approved = parse(row.approved_manifest);
    // A change that only removes grants or touches cosmetic fields applies at once.
    if (approved && row.approved_hash !== hash && !needsApproval(diffGrants(approved, m))) {
      update.approved_manifest = update.current_manifest;
      update.approved_hash = hash;
      await audit(this.db, {
        actor,
        action: "system.update",
        target: row.id,
        details: { version: m.version },
      });
    } else if (row.current_hash !== hash && approved) {
      await audit(this.db, {
        actor,
        action: "system.change-requested",
        target: row.id,
        details: { version: m.version },
      });
    }
    await this.db.updateTable("systems").set(update).where("id", "=", row.id).execute();
  }

  private row(id: string) {
    return this.db.selectFrom("systems").selectAll().where("id", "=", id).executeTakeFirst();
  }

  private async mustRow(id: string) {
    const row = await this.row(id);
    if (!row) throw new HttpError(404, `No system with the id "${id}".`);
    return row;
  }
}

function parse(json: string | null): Manifest | null {
  return json ? (JSON.parse(json) as Manifest) : null;
}

/** The approved manifest with the current cosmetic fields, which never need approval. */
function withCosmetics(approved: Manifest, current: Manifest): Manifest {
  const { name, version, description, icon, docs, health } = current;
  return { ...approved, name, version, description, icon, docs, health };
}

function view(r: Row): SystemView {
  const m = JSON.parse(r.current_manifest) as Manifest;
  const approved = parse(r.approved_manifest);
  return {
    id: r.id,
    name: m.name,
    version: m.version,
    description: m.description,
    icon: m.icon,
    baseUrl: m.baseUrl,
    manifestUrl: r.manifest_url,
    status: r.status,
    registeredVia: r.registered_via,
    createdAt: r.created_at,
    lastCheckedAt: r.last_checked_at,
    lastError: r.last_error,
    approvedAt: r.approved_at,
    approvedBy: r.approved_by,
    needsApproval:
      r.current_hash !== r.approved_hash && (!approved || needsApproval(diffGrants(approved, m))),
    currentHash: r.current_hash,
    approvedHash: r.approved_hash,
  };
}
