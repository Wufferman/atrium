import { clientSecretFromConnectToken, validateManifest, type Issue, type Manifest } from "@atrium/contract";
import { audit } from "../audit.js";
import type { Database, Db } from "../db.js";
import { iconChoices, type IconChoice } from "../system-icons.js";
import { HttpError, hashManifest, now } from "../util.js";
import { challengeSystem, fetchManifest, type ConfirmResult, type FetchOptions } from "./fetch.js";
import { diffGrants, needsApproval, type CategoryDiff } from "@atrium/contract";

type Row = Database["systems"];

export interface SystemView {
  id: string;
  name: string;
  version: string;
  description?: string;
  icon?: string;
  /** An administrator's icon and colour for the system, shown instead of its own. */
  iconChoice?: IconChoice;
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
    /** This Atrium's public URL, part of every connect challenge. */
    private atriumUrl: string,
  ) {
    // Every method that writes to "systems" drops the cache of active manifests when it is done, even if it failed
    // half way.
    for (const name of [
      "register",
      "registerExternal",
      "refresh",
      "approve",
      "setStatus",
      "remove",
    ] as const) {
      const original = this[name].bind(this) as (...args: unknown[]) => Promise<unknown>;
      (this as Record<string, unknown>)[name] = async (...args: unknown[]) => {
        try {
          return await original(...args);
        } finally {
          this.active = undefined;
        }
      };
    }
  }

  /**
   * The active manifests, read at most every few seconds: the shell, every page's frame-src and every request from a
   * system need them. Writes here drop it at once; the time limit covers other Atrium processes on the same database.
   */
  private active?: { at: number; manifests: Promise<Manifest[]> };
  private static readonly ACTIVE_TTL_MS = 5_000;

  /**
   * The client secrets a system may authenticate with (OIDC sign-in, broker, events, notify). A secret an
   * administrator created, or pre-shared, is the only one. Otherwise each valid connect token for the system gives one
   * (clientSecretFromConnectToken), the one it last proved with first: a system then needs only its connect token.
   */
  async clientSecrets(id: string): Promise<string[]> {
    const created = await this.db
      .selectFrom("oidc_clients")
      .select("secret")
      .where("system_id", "=", id)
      .executeTakeFirst();
    if (created) return [created.secret];
    const tokens = await this.db
      .selectFrom("registration_tokens")
      .select(["token_hash", "last_used_at"])
      .where("system_id", "=", id)
      .where("revoked_at", "is", null)
      .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", now())]))
      .orderBy("created_at", "desc")
      .execute();
    tokens.sort((a, b) => (b.last_used_at ?? "").localeCompare(a.last_used_at ?? ""));
    return Promise.all(tokens.map((t) => clientSecretFromConnectToken(t.token_hash, this.atriumUrl)));
  }

  /**
   * Challenges the system to prove it holds the connect token this Atrium created for it. Tokens are per system: a
   * token confirms only the system id it was created for, so a leaked token exposes nothing else.
   */
  async confirm(m: Manifest, onlyToken?: string): Promise<ConfirmResult> {
    let q = this.db
      .selectFrom("registration_tokens")
      .select(["id", "token_hash"])
      .where("system_id", "=", m.id)
      .where("revoked_at", "is", null)
      .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", now())]));
    if (onlyToken) q = q.where("id", "=", onlyToken);
    const tokens = await q.execute();
    if (!tokens.length) {
      return {
        ok: false,
        refused: true,
        error: `There is no valid connect token for "${m.id}". Create one under Connect tokens, set it in the system as ATRIUM_CONNECT_TOKEN with ATRIUM_URL=${this.atriumUrl}, and restart it. Only the system's operator can do this, so nobody can attach a system without its owner's consent.`,
      };
    }
    const r = await challengeSystem(m, this.atriumUrl, tokens, this.fetchOptions);
    if (r.ok) {
      await this.db
        .updateTable("registration_tokens")
        .set({ last_used_at: now() })
        .where("id", "=", r.tokenId)
        .execute();
    }
    return r;
  }

  private async mustConfirm(m: Manifest, onlyToken?: string) {
    const r = await this.confirm(m, onlyToken);
    if (!r.ok) throw new HttpError(403, r.error);
  }

  /** Adds a system by URL, or re-reads it if it is already registered from that URL. */
  async register(
    url: string,
    via: Row["registered_via"],
    actor: string,
    expectedId?: string,
    /** When the system registers itself: the token it used, which must also be the one it proves. */
    onlyToken?: string,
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
    if (expectedId && m.id !== expectedId) {
      throw new HttpError(403, `This connect token belongs to the system "${expectedId}", not "${m.id}".`);
    }
    const confirmed = await this.confirm(m, onlyToken);
    if (!confirmed.ok) {
      await audit(this.db, {
        actor,
        action: "system.register",
        target: m.id,
        outcome: "failure",
        details: { url, error: "not confirmed by the system" },
      });
      throw new HttpError(403, confirmed.error);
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

  /**
   * Adds or updates an external system (M12): a product that cannot serve a manifest or prove consent, such as Gitea
   * or Grafana, described by an administrator. Writing it is the administrator's approval. It may only declare what
   * needs no proof from the system: pages, roles, health and sign-in through Atrium.
   */
  async registerExternal(input: unknown, actor: string): Promise<{ system: SystemDetail; created: boolean }> {
    const result = validateManifest(input);
    const errors: Issue[] = result.issues.filter((i) => i.severity === "error");
    const m = result.manifest;
    if (m) {
      const refuse = (path: string, what: string) =>
        errors.push({
          severity: "error",
          path,
          message: `an external system cannot ${what}: it cannot prove which Atrium it trusts. Remove "${path}", or connect the system with a connect token (or through a bridge) instead.`,
        });
      if (m.provides?.length) refuse("provides", "provide capabilities");
      if (m.requires?.length) refuse("requires", "use capabilities");
      if (m.events) refuse("events", "send or receive events");
      if (m.mcp) refuse("mcp", "offer MCP tools through Atrium");
    }
    if (!m || errors.length) {
      throw new HttpError(
        422,
        `This manifest cannot be used: ${errors
          .slice(0, 5)
          .map((i) => `${i.path || "(manifest)"}: ${i.message}`)
          .join("; ")}`,
        result.issues,
      );
    }
    const existing = await this.row(m.id);
    if (existing && existing.registered_via !== "external")
      throw new HttpError(
        409,
        `"${m.id}" is a connected system that describes itself; it cannot be replaced by a written manifest. Choose another id.`,
      );
    const t = now();
    const json = JSON.stringify(m);
    const hash = hashManifest(m);
    const approved = { approved_manifest: json, approved_hash: hash, approved_at: t, approved_by: actor };
    if (existing) {
      await this.db
        .updateTable("systems")
        .set({
          current_manifest: json,
          current_hash: hash,
          last_checked_at: t,
          last_error: null,
          ...approved,
        })
        .where("id", "=", m.id)
        .execute();
    } else {
      await this.db
        .insertInto("systems")
        .values({
          id: m.id,
          manifest_url: `external:${m.id}`,
          status: "active",
          current_manifest: json,
          current_hash: hash,
          ...approved,
          last_checked_at: t,
          last_error: null,
          registered_via: "external",
          created_at: t,
        })
        .execute();
    }
    await audit(this.db, {
      actor,
      action: existing ? "system.external-update" : "system.external-add",
      target: m.id,
      details: { baseUrl: m.baseUrl },
    });
    return { system: await this.detail(m.id), created: !existing };
  }

  /** Re-reads one system's manifest. Errors are recorded; the approved manifest stays in use. */
  async refresh(id: string, actor = "atrium"): Promise<SystemDetail> {
    const row = await this.mustRow(id);
    // An external system has no manifest to read: an administrator keeps it up to date.
    if (row.registered_via === "external") return this.detail(id);
    const got = await fetchManifest(row.manifest_url, this.fetchOptions);
    let confirmed: ConfirmResult | undefined;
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
    } else if ((confirmed = await this.confirm(got.manifest)) && !confirmed.ok && !confirmed.refused) {
      // Unreachable: nothing is known, so nothing changes but the error shown.
      await this.db
        .updateTable("systems")
        .set({ last_checked_at: now(), last_error: confirmed.error })
        .where("id", "=", id)
        .execute();
    } else if (!confirmed.ok) {
      // The system no longer proves its consent (token removed, changed or revoked): stop using it at once.
      const error = confirmed.error;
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
          details: { reason: "the connect proof failed" },
        });
      }
    } else {
      await this.apply(row, got.manifest, actor);
    }
    return this.detail(id);
  }

  async refreshAll(): Promise<void> {
    const rows = await this.db
      .selectFrom("systems")
      .select("id")
      .where("status", "!=", "disabled")
      .where("registered_via", "!=", "external")
      .execute();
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
    if (row.registered_via !== "external")
      await this.mustConfirm(JSON.parse(row.current_manifest) as Manifest);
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
    if (status === "active" && row.registered_via !== "external") {
      await this.mustConfirm(JSON.parse(row.current_manifest) as Manifest);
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
    await this.db.transaction().execute(async (tx) => {
      await tx.deleteFrom("systems").where("id", "=", id).execute();
      // Its client secret goes too: if the id is added again later, whoever holds the old secret must not get back in.
      await tx.deleteFrom("oidc_clients").where("system_id", "=", id).execute();
      await tx.deleteFrom("health_checks").where("system_id", "=", id).execute();
      await tx.deleteFrom("audit_cursors").where("system_id", "=", id).execute();
      await tx.deleteFrom("settings").where("key", "=", `system-icon.${id}`).execute();
    });
    await audit(this.db, { actor, action: "system.remove", target: id });
  }

  async list(): Promise<SystemView[]> {
    const rows = await this.db.selectFrom("systems").selectAll().orderBy("id").execute();
    const choices = await iconChoices(this.db);
    return rows.map((r) => ({ ...view(r), iconChoice: choices.get(r.id) }));
  }

  async detail(id: string): Promise<SystemDetail> {
    const row = await this.mustRow(id);
    const manifest = JSON.parse(row.current_manifest) as Manifest;
    const approved = parse(row.approved_manifest);
    const iconChoice = (await iconChoices(this.db)).get(id);
    return { ...view(row), iconChoice, diff: diffGrants(approved, manifest), manifest, approved };
  }

  /** The approved manifests of active systems: what the rest of Atrium works with. */
  /** Active systems an administrator described (M12): products that cannot say whether they may be framed. */
  private externalIds = new Set<string>();
  async isExternal(id: string): Promise<boolean> {
    await this.activeManifests();
    return this.externalIds.has(id);
  }

  async activeManifests(): Promise<Manifest[]> {
    if (this.active && Date.now() - this.active.at < Registry.ACTIVE_TTL_MS) return this.active.manifests;
    const manifests = this.readActive();
    this.active = { at: Date.now(), manifests };
    manifests.catch(() => (this.active = undefined));
    return manifests;
  }

  private async readActive(): Promise<Manifest[]> {
    const rows = await this.db
      .selectFrom("systems")
      .select(["id", "approved_manifest", "current_manifest", "registered_via"])
      .where("status", "=", "active")
      .orderBy("id")
      .execute();
    this.externalIds = new Set(rows.filter((r) => r.registered_via === "external").map((r) => r.id));
    return rows.map((r) =>
      withCosmetics(JSON.parse(r.approved_manifest!) as Manifest, JSON.parse(r.current_manifest) as Manifest),
    );
  }

  /** The approved manifest of one active system, or null. */
  async activeManifest(id: string): Promise<Manifest | null> {
    if (this.active && Date.now() - this.active.at < Registry.ACTIVE_TTL_MS)
      return (await this.active.manifests).find((m) => m.id === id) ?? null;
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
  // How the system verifies Atrium's signatures is its own choice and grants nothing: it applies without approval.
  const { name, version, description, icon, docs, health, tokenSigning } = current;
  return { ...approved, name, version, description, icon, docs, health, tokenSigning };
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
