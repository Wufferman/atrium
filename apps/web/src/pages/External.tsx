import { useState, type FormEvent } from "react";
import { api } from "../api.js";
import type { SystemDetail } from "../types.js";
import { Icon } from "../icons.js";
import { ErrorBox, useAction } from "../ui.js";

type Json = Record<string, unknown>;

/** What Atrium found at an address (POST /api/admin/probe). */
interface Probe {
  url: string;
  reachable: boolean;
  error?: string;
  status?: number;
  title?: string;
  icon?: string;
  framing?: { allowed: boolean; reason: string };
  signIn?: boolean;
}

const idOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/** Pages as "Label /path" lines, the way an administrator types them. */
function navToText(m: Json): string {
  const nav = ((m.ui as Json | undefined)?.nav as { label: string; path: string }[] | undefined) ?? [];
  return nav.map((n) => `${n.label} ${n.path}`).join("\n");
}
function textToNav(text: string) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const at = l.lastIndexOf(" ");
      return at > 0 && l.slice(at + 1).startsWith("/")
        ? { label: l.slice(0, at).trim(), path: l.slice(at + 1) }
        : { label: l, path: "/" };
    });
}

/**
 * Adds or edits an external system: a product such as Gitea or Grafana that cannot describe itself. The administrator
 * writes the parts of its manifest that need no proof from the product; other fields of an existing manifest (sign-in,
 * roles) are kept as they are.
 */
export function ExternalForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial?: Json;
  onSaved: (s: SystemDetail) => void;
  onCancel?: () => void;
}) {
  const ui = (initial?.ui as Json | undefined) ?? {};
  const [name, setName] = useState(String(initial?.name ?? ""));
  const [id, setId] = useState(String(initial?.id ?? ""));
  const [baseUrl, setBaseUrl] = useState(String(initial?.baseUrl ?? ""));
  const [description, setDescription] = useState(String(initial?.description ?? ""));
  const [pages, setPages] = useState(initial ? navToText(initial) : "Home /");
  const [health, setHealth] = useState(String(initial?.health ?? ""));
  const [framed, setFramed] = useState(ui.embed !== "link");
  const oidc = (initial?.auth as { oidc?: { redirectUris?: string[] } } | undefined)?.oidc;
  const [redirect, setRedirect] = useState(oidc?.redirectUris?.join(" ") ?? "");
  const [roles, setRoles] = useState(
    ((initial?.roles as (string | { id: string })[] | undefined) ?? [])
      .map((r) => (typeof r === "string" ? r : r.id))
      .join(", "),
  );
  const [icon, setIcon] = useState(initial?.icon as string | undefined);
  const save = useAction();
  const editing = !!initial;
  const [probe, setProbe] = useState<Probe>();
  const [probing, setProbing] = useState(false);
  const [tested, setTested] = useState("");

  // Reads the address as Atrium's server sees it, and fills in what it learns.
  const test = async () => {
    const url = baseUrl.trim();
    if (!url || probing) return;
    setProbing(true);
    setTested(url);
    try {
      const p = await api.post<Probe>("/api/admin/probe", { url });
      setProbe(p);
      if (!p.reachable) return;
      if (
        p.url !== url &&
        new URL(p.url).origin !== new URL(url.includes("://") ? url : `https://${url}`).origin
      )
        setBaseUrl(new URL(p.url).origin);
      if (!name.trim() && p.title) setName(p.title.split(/\s[-|·–]\s/)[0]!.slice(0, 64));
      if (p.framing) setFramed(p.framing.allowed);
      if (!icon && p.icon) setIcon(p.icon);
    } catch (err) {
      setProbe({ url, reachable: false, error: (err as Error).message });
    } finally {
      setProbing(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const manifest: Json = {
      ...initial,
      atrium: 1,
      id: id || idOf(name),
      name,
      version: String(initial?.version ?? "external"),
      baseUrl: baseUrl.replace(/\/+$/, ""),
      ui: { ...ui, embed: framed ? "iframe" : "link", nav: textToNav(pages) },
    };
    if (description.trim()) manifest.description = description.trim();
    else delete manifest.description;
    if (health.trim()) manifest.health = health.trim();
    else delete manifest.health;
    if (icon) manifest.icon = icon;
    // Sign-in through Atrium: the product's OpenID Connect callback, and the roles Atrium hands it.
    const redirectUris = redirect.split(/\s+/).filter(Boolean);
    if (redirectUris.length) manifest.auth = { ...(initial?.auth as Json), oidc: { ...oidc, redirectUris } };
    else delete manifest.auth;
    const roleIds = roles
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean);
    if (roleIds.length) {
      const known = new Map(
        ((initial?.roles as (string | { id: string })[] | undefined) ?? []).map((r) => [
          typeof r === "string" ? r : r.id,
          r,
        ]),
      );
      manifest.roles = roleIds.map((r) => known.get(r) ?? r);
    } else delete manifest.roles;
    void save.run(
      async () => {
        const r = await api.post<{ system: SystemDetail }>("/api/admin/systems/external", { manifest });
        onSaved(r.system);
        return r.system.name;
      },
      (name) => `Saved ${name}`,
    );
  };

  return (
    <form className="external-form" onSubmit={submit}>
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Grafana" required />
      </label>
      <label>
        Id
        <input
          value={id || idOf(name)}
          onChange={(e) => setId(e.target.value)}
          disabled={editing}
          placeholder="grafana"
          required
        />
      </label>
      <label className="wide">
        Address
        <span className="address-row">
          <input
            type="url"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            onBlur={() => {
              if (!editing && baseUrl.trim() && baseUrl.trim() !== tested) void test();
            }}
            placeholder="https://grafana.example.com"
            required
          />
          <button type="button" onClick={() => void test()} disabled={probing || !baseUrl.trim()}>
            {probing ? "Testing…" : "Test the address"}
          </button>
        </span>
      </label>
      {probe && (
        <div
          className={`wide probe ${!probe.reachable ? "bad" : probe.framing?.allowed ? "good" : "warn"}`}
          role="status"
        >
          {!probe.reachable ? (
            <p>{probe.error}</p>
          ) : (
            <>
              <p>
                {icon && <img src={icon} alt="" className="probe-icon" onError={() => setIcon(undefined)} />}
                <strong>{probe.title ?? new URL(probe.url).host}</strong>{" "}
                <span className="faint">answered {probe.status}</span>
              </p>
              <p>
                <Icon name={probe.framing?.allowed ? "check" : "external"} />{" "}
                {probe.framing?.allowed ? "Can be shown inside Atrium. " : "Opens in a new tab. "}
                <span className="faint">{probe.framing?.reason}</span>
              </p>
              {probe.signIn && (
                <p className="faint">
                  It asks people to sign in. If it supports OpenID Connect, fill in its callback path below,
                  and people sign in to it through Atrium.
                </p>
              )}
            </>
          )}
        </div>
      )}
      <label className="wide">
        Description <span className="faint">(optional)</span>
        <input value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label className="wide">
        Pages <span className="faint">one per line: a label, then its path</span>
        <textarea rows={3} value={pages} onChange={(e) => setPages(e.target.value)} />
      </label>
      <label>
        Health path <span className="faint">(optional)</span>
        <input value={health} onChange={(e) => setHealth(e.target.value)} placeholder="/api/health" />
      </label>
      <label className="wide">
        Sign-in callback path{" "}
        <span className="faint">(optional: sign in through Atrium with OpenID Connect)</span>
        <input
          value={redirect}
          onChange={(e) => setRedirect(e.target.value)}
          placeholder="Grafana: /login/generic_oauth · Gitea: /user/oauth2/atrium/callback"
        />
      </label>
      <label>
        Roles <span className="faint">(optional, comma-separated)</span>
        <input value={roles} onChange={(e) => setRoles(e.target.value)} placeholder="viewer, editor, admin" />
      </label>
      <label className="check">
        <input type="checkbox" checked={framed} onChange={(e) => setFramed(e.target.checked)} />
        Show inside Atrium{" "}
        <span className="faint">
          {probe?.framing
            ? probe.framing.allowed
              ? "(the address test found it may be)"
              : "(the address test found it refuses: it would show an empty frame)"
            : "(only if the product allows being shown inside other sites; test the address to find out)"}
        </span>
      </label>
      <div className="wide external-actions">
        <button className="primary" disabled={save.busy}>
          {editing ? "Save" : "Add external system"}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      <div className="wide">
        <ErrorBox error={save.error} />
      </div>
    </form>
  );
}
