import type { CategoryDiff } from "@atrium/contract";
import { useState } from "react";
import { ExternalForm } from "./External.js";
import { Icon } from "../icons.js";
import { MdiField, isMdi } from "../mdi.js";
import { FOLDER_COLORS } from "../sidebar.js";
import { api } from "../api.js";
import { MoreButton } from "../contextmenu.js";
import { inWords } from "../words.js";
import { Link, navigate } from "../router.js";
import type { SystemDetail } from "../types.js";
import {
  ErrorBox,
  PageHead,
  StatusBadge,
  SystemIcon,
  useAction,
  useLoad,
  when,
  Loading,
  iconOfView,
  setSystemIcons,
  type ToastArgs,
} from "../ui.js";

function Diff({ diff, showUnchanged }: { diff: CategoryDiff[]; showUnchanged: boolean }) {
  const cats = diff.filter(
    (d) => d.added.length || d.removed.length || d.changed.length || (showUnchanged && d.unchanged.length),
  );
  if (!cats.length) return <p className="muted">This system asks for nothing beyond being listed.</p>;
  return (
    <>
      {cats.map((d) => (
        <div className="diff-cat" key={d.category}>
          <h3>{d.label}</h3>
          {d.added.map((i) => (
            <div className="diff-item added" key={`a${i.key}`}>
              <span className="sign">+</span>
              <span>{i.text}</span>
            </div>
          ))}
          {d.changed.map((c) => (
            <div className="diff-item changed" key={`c${c.to.key}`}>
              <span className="sign">~</span>
              <span>
                {c.to.text} <span className="faint">(was {c.from.text})</span>
              </span>
            </div>
          ))}
          {d.removed.map((i) => (
            <div className="diff-item removed" key={`r${i.key}`}>
              <span className="sign">−</span>
              <span>{i.text}</span>
            </div>
          ))}
          {showUnchanged &&
            d.unchanged.map((i) => (
              <div className="diff-item same" key={`u${i.key}`}>
                <span className="sign">·</span>
                <span>{i.text}</span>
              </div>
            ))}
        </div>
      ))}
    </>
  );
}

/** What a system asks for or may do, a sentence each; the exact names are under the technical details. */
function May({ diff }: { diff: CategoryDiff[] }) {
  const lines = inWords(diff);
  if (!lines.length) return <p className="muted">Nothing beyond being listed here.</p>;
  return (
    <ul className="may">
      {lines.map((l) => (
        <li key={l.text}>
          <Icon name={l.icon} />
          <span>{l.text}</span>
        </li>
      ))}
    </ul>
  );
}

function UsesPanel({ id }: { id: string }) {
  const { data } = useLoad(
    () => api.get<{ uses: { capability: string; providers: string[] }[] }>(`/api/admin/systems/${id}/uses`),
    [id],
  );
  if (!data) return null;
  return (
    <div className="panel">
      <h2>Capabilities it uses</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Atrium's broker connects the system to these providers with short-lived tokens.
      </p>
      <table className="table">
        <tbody>
          {data.uses.map((u) => (
            <tr key={u.capability}>
              <td>
                <code>{u.capability}</code>
              </td>
              <td>
                {u.providers.length ? (
                  u.providers.map((p) => (
                    <Link key={p} to={`/admin/systems/${p}`} className="spaced">
                      {p}
                    </Link>
                  ))
                ) : (
                  <span className="badge warn">no active provider</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface CheckResult {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail" | "skip";
  detail?: string;
  fix?: string;
}

/** The conformance check (`atrium check`), run by Atrium against the system as Atrium sees it. */
function CheckPanel({ id }: { id: string }) {
  const [report, setReport] = useState<{ results: CheckResult[]; summary: Record<string, number> }>();
  const [showPassed, setShowPassed] = useState(false);
  const act = useAction();
  const run = () =>
    void act.run(async () => {
      const r = await api.post<{ results: CheckResult[]; summary: Record<string, number> }>(
        `/api/admin/systems/${id}/check`,
      );
      setReport(r);
    });
  const shown = report?.results.filter((r) => showPassed || r.status === "fail" || r.status === "warn") ?? [];
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Check</h2>
        <button onClick={run} disabled={act.busy}>
          {act.busy ? "Checking…" : report ? "Check again" : "Run the check"}
        </button>
      </div>
      {!report && (
        <p className="muted" style={{ marginTop: 0 }}>
          Checks the system against the contract the way this Atrium sees it: manifest, health, framing, that
          its endpoints refuse calls without a token, and how Atrium signs for it. The same check as{" "}
          <code>atrium check</code>.
        </p>
      )}
      {report && (
        <>
          <p style={{ marginTop: 0 }}>
            <span className="badge active">{report.summary.pass} passed</span>{" "}
            {!!report.summary.warn && <span className="badge pending">{report.summary.warn} to improve</span>}{" "}
            {!!report.summary.fail && <span className="badge error">{report.summary.fail} failed</span>}{" "}
            <button className="link" onClick={() => setShowPassed((v) => !v)}>
              {showPassed ? "Hide passed" : "Show all"}
            </button>
          </p>
          {!shown.length && <p className="faint">Nothing to fix.</p>}
          <ul className="check-list">
            {shown.map((r) => (
              <li key={r.id + r.title} className={r.status}>
                <strong>{r.title}</strong>
                {r.detail && <div className="muted">{r.detail}</div>}
                {r.fix && <div className="fix">Fix: {r.fix}</div>}
              </li>
            ))}
          </ul>
        </>
      )}
      <ErrorBox error={act.error} />
    </div>
  );
}

function CredentialsPanel({ id, signIn, external }: { id: string; signIn: boolean; external?: boolean }) {
  const [version, setVersion] = useState(0);
  const { data } = useLoad(
    () =>
      api.get<{
        issuer: string;
        discovery: string;
        clientId: string;
        secretCreatedAt: string | null;
        secretCreatedBy: string | null;
        secretFromConnectToken?: boolean;
      }>(`/api/admin/systems/${id}/oidc`),
    [id, version],
  );
  const [created, setCreated] = useState<string>();
  const act = useAction();
  const create = () => {
    if (
      data?.secretCreatedAt &&
      !confirm(
        "Replace the client secret? The system cannot sign people in or call capabilities until it has the new one.",
      )
    )
      return;
    void act.run(
      async () =>
        setCreated(
          (await api.post<{ clientSecret: string }>(`/api/admin/systems/${id}/oidc/secret`)).clientSecret,
        ),
      ["New client secret created", { detail: "Copy it now: it is shown only once." }],
    );
  };
  const backToDerived = () => {
    if (
      !confirm(
        "Remove the created client secret? The system then authenticates with the secret that follows from its connect token, so it no longer needs ATRIUM_CLIENT_SECRET.",
      )
    )
      return;
    void act.run(async () => {
      await api.del(`/api/admin/systems/${id}/oidc/secret`);
      setCreated(undefined);
      setVersion((v) => v + 1);
    }, "The connect token gives the secret again");
  };
  if (!data) return null;
  return (
    <div className="panel">
      <h2>Credentials</h2>
      {external ? (
        <p className="muted" style={{ marginTop: 0 }}>
          Configure the product's OpenID Connect sign-in with this issuer, client id and secret, and the
          scopes <code>openid email profile roles</code>. People's roles in it arrive in the{" "}
          <code>roles</code> claim.
        </p>
      ) : (
        <p className="muted" style={{ marginTop: 0 }}>
          The system authenticates to Atrium with its id and client secret to send events and notifications,
          call other systems' capabilities
          {signIn ? (
            <>
              {" "}
              and to sign people in. For sign-in, configure OpenID Connect with the issuer below and the
              scopes <code>openid email profile roles</code>.
            </>
          ) : (
            "."
          )}
        </p>
      )}
      <dl className="facts">
        {signIn && (
          <>
            <dt>Issuer</dt>
            <dd>
              <code>{data.issuer}</code>
            </dd>
          </>
        )}
        <dt>Client id</dt>
        <dd>
          <code>{data.clientId}</code>
        </dd>
        <dt>Client secret</dt>
        <dd>
          {data.secretCreatedAt ? (
            <>
              created {when(data.secretCreatedAt)} by {data.secretCreatedBy}
              {!external && (
                <button
                  className="link"
                  onClick={backToDerived}
                  disabled={act.busy}
                  style={{ marginLeft: 8 }}
                >
                  Use the connect token's instead
                </button>
              )}
            </>
          ) : data.secretFromConnectToken ? (
            <span title="Both sides compute it from the connect token; it is never copied or sent.">
              follows from its connect token: the system needs nothing more than{" "}
              <code>ATRIUM_CONNECT_TOKEN</code>
            </span>
          ) : (
            "not created yet"
          )}{" "}
          <button onClick={create} disabled={act.busy} style={{ marginLeft: 8 }}>
            {data.secretCreatedAt
              ? "Replace"
              : data.secretFromConnectToken
                ? "Create a separate one"
                : "Create"}
          </button>
        </dd>
      </dl>
      {created && (
        <>
          <div className="note">Copy the secret now; it is not shown again.</div>
          <div className="secret">
            <code>{created}</code>
          </div>
        </>
      )}
      <ErrorBox error={act.error} />
    </div>
  );
}

/**
 * An administrator's icon for a system: any Material Design Icon and a tile colour, shown everywhere instead of the
 * system's own logo, for everyone. "Use its own" puts back what the system declares.
 */
function IconPanel(props: { system: SystemDetail; onSaved: (s: SystemDetail) => void; onClose: () => void }) {
  const s = props.system;
  const choice = s.iconChoice ?? {};
  const act = useAction();
  const save = (next: { icon?: string; color?: string }) =>
    void act.run(async () => {
      const body = Object.fromEntries(Object.entries(next).filter(([, v]) => v));
      await api.put(`/api/admin/systems/${s.id}/icon`, body);
      const r = await api.get<{ system: SystemDetail }>(`/api/admin/systems/${s.id}`);
      setSystemIcons([iconOfView(r.system)]);
      props.onSaved(r.system);
    });
  const declared = isMdi(s.manifest.icon) ? s.manifest.icon : undefined;
  return (
    <div className="panel icon-panel" onKeyDown={(e) => e.key === "Escape" && props.onClose()}>
      <h2>Icon</h2>
      <p className="muted small">
        Shown for {s.name} everywhere in Atrium, for everyone, instead of
        {declared ? ` the icon it declares (${declared})` : " the logo Atrium finds on its pages"}.
      </p>
      <div className="icon-panel-row">
        <MdiField
          value={choice.icon ?? ""}
          color={choice.color}
          placeholder="An MDI icon, such as rocket-launch"
          onPick={(icon) => save({ ...choice, icon })}
        />
        <div className="picker-colors" role="group" aria-label="Tile colour">
          <button
            className={`swatch none${!choice.color ? " on" : ""}`}
            aria-pressed={!choice.color}
            aria-label="Default colour"
            title="Default colour"
            onClick={() => save({ ...choice, color: undefined })}
          />
          {FOLDER_COLORS.map((c) => (
            <button
              key={c}
              className={`swatch${choice.color === c ? " on" : ""}`}
              aria-pressed={choice.color === c}
              aria-label={c}
              title={c}
              style={{ background: c }}
              onClick={() => save({ ...choice, color: c })}
            />
          ))}
        </div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <button onClick={() => save({})} disabled={act.busy || (!choice.icon && !choice.color)}>
          Use its own icon
        </button>
        <button className="link" onClick={props.onClose}>
          Close
        </button>
      </div>
      <ErrorBox error={act.error} />
    </div>
  );
}

export function SystemPage({ id, onChange }: { id: string; onChange: () => void }) {
  const { data, error, setData } = useLoad(
    () => api.get<{ system: SystemDetail }>(`/api/admin/systems/${id}`),
    [id],
  );
  const act = useAction();
  const [editing, setEditing] = useState(false);
  const [iconing, setIconing] = useState(false);
  const s = data?.system;

  const DONE: Record<string, (name: string) => ToastArgs> = {
    refresh: (n) => [`Read ${n}'s manifest again`, {}],
    disable: (n) => [`${n} is disabled`, { action: { label: "Undo", run: () => doAction("enable") } }],
    enable: (n) => [`${n} is enabled`, {}],
    approve: (n) => [`${n} is approved`, { detail: "People with a role in it see it now." }],
  };
  const doAction = (path: string, body?: unknown): void =>
    void act.run(
      async () => {
        const r = await api.post<{ system: SystemDetail }>(`/api/admin/systems/${id}/${path}`, body);
        setData(r);
        onChange();
        return r.system.name;
      },
      (name) => DONE[path]?.(name),
    );
  const remove = () => {
    if (!confirm(`Remove "${s?.name}" from Atrium? It can be added again later.`)) return;
    void act.run(async () => {
      await api.del(`/api/admin/systems/${id}`);
      onChange();
      navigate("/admin/systems");
    }, `Removed ${s?.name}`);
  };

  if (error) return <ErrorBox error={error} />;
  if (!s) return <Loading lines={5} />;
  const first = !s.approvedHash;
  /** What it was approved for, whatever it asks for now. */
  const allowed = s.diff.map((d) => ({
    ...d,
    unchanged: [...d.unchanged, ...d.removed, ...d.changed.map((c) => c.from)],
    added: [],
    removed: [],
    changed: [],
  }));

  return (
    <>
      <p style={{ margin: "0 0 10px" }}>
        <Link to="/admin/systems">← Systems</Link>
      </p>
      <PageHead
        title={
          <span className="sys">
            <button
              className="icon-edit"
              title="Change the icon"
              aria-label={`Change the icon of ${s.name}`}
              aria-expanded={iconing}
              onClick={() => setIconing((v) => !v)}
            >
              <SystemIcon id={s.id} name={s.name} big />
              <span className="icon-edit-badge" aria-hidden>
                <Icon name="pencil" />
              </span>
            </button>
            <span>
              {s.name} <StatusBadge system={s} />
              <div className="faint" style={{ fontWeight: 400, fontSize: 13 }}>
                {s.id} · version {s.version}
              </div>
            </span>
          </span>
        }
      >
        {s.status === "disabled" && (
          <button className="primary" onClick={() => doAction("enable")} disabled={act.busy}>
            Enable
          </button>
        )}
        {s.registeredVia === "external" && (
          <button onClick={() => setEditing(true)} disabled={act.busy || editing}>
            Edit
          </button>
        )}
        <MoreButton
          title={s.name}
          items={() => [
            ...(s.registeredVia === "external"
              ? []
              : [{ label: "Read manifest again", icon: "reload" as const, run: () => doAction("refresh") }]),
            { label: "Change the icon", icon: "pencil", run: () => setIconing(true) },
            ...(s.status === "active"
              ? [{ label: "Disable", icon: "eyeoff" as const, run: () => doAction("disable") }]
              : []),
            "-",
            { label: "Remove", icon: "trash", danger: true, run: remove },
          ]}
        />
      </PageHead>
      <ErrorBox error={act.error} />
      {iconing && (
        <IconPanel system={s} onSaved={(system) => setData({ system })} onClose={() => setIconing(false)} />
      )}
      {editing && (
        <div className="panel">
          <h2>Edit {s.name}</h2>
          <ExternalForm
            initial={s.manifest as unknown as Record<string, unknown>}
            onCancel={() => setEditing(false)}
            onSaved={(system) => {
              setData({ system });
              setEditing(false);
              onChange();
            }}
          />
        </div>
      )}
      {s.lastError && (
        <div className="error-box">
          <strong>The last read failed ({when(s.lastCheckedAt)}).</strong>{" "}
          {s.approvedHash ? "Atrium keeps using the approved manifest." : ""}
          {"\n"}
          {s.lastError}
        </div>
      )}

      {s.needsApproval && (
        <div className="panel approval">
          <h2>{first ? "This system asks to join Atrium" : "This system asks for more"}</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            {first
              ? "Review what it asks for. Atrium uses none of it until you approve."
              : "Until you approve, Atrium keeps using what you approved before. Removals and cosmetic changes have already been applied."}
          </p>
          <May
            diff={s.diff.map((d) => ({
              ...d,
              added: [...d.added, ...d.changed.map((c) => c.to)],
              unchanged: [],
            }))}
          />
          <details className="more" open={!first} style={{ marginTop: 14 }}>
            <summary>Exactly what it asks for</summary>
            <Diff diff={s.diff} showUnchanged={false} />
          </details>
          <div className="actions" style={{ marginTop: 14 }}>
            <button
              className="primary"
              onClick={() => doAction("approve", { hash: s.currentHash })}
              disabled={act.busy}
            >
              {first ? "Approve and activate" : "Approve change"}
            </button>
          </div>
        </div>
      )}

      <div className={first ? "" : "grid-2"}>
        <div className="panel">
          <h2>About</h2>
          {s.description && <p style={{ marginTop: 0 }}>{s.description}</p>}
          <dl className="facts">
            <dt>Address</dt>
            <dd>
              <a href={s.baseUrl} target="_blank" rel="noreferrer">
                {s.baseUrl}
              </a>
            </dd>
            <dt>Approved</dt>
            <dd>{s.approvedAt ? `${when(s.approvedAt)} by ${s.approvedBy}` : "not yet"}</dd>
            <dt>Last read</dt>
            <dd>{when(s.lastCheckedAt)}</dd>
          </dl>
        </div>
        {!first && (
          <div className="panel">
            <h2>What it may do</h2>
            <May diff={allowed} />
          </div>
        )}
      </div>

      {s.registeredVia !== "external" && <CheckPanel id={s.id} />}

      {s.approved && s.status !== "pending" && s.registeredVia === "external" && !!s.approved.auth?.oidc && (
        <CredentialsPanel id={s.id} signIn external />
      )}

      <details className="more">
        <summary>Technical details</summary>
        <div className="panel">
          <h2>Manifest and signatures</h2>
          <dl className="facts">
            <dt>Manifest</dt>
            <dd>
              <code>{s.manifestUrl}</code>
            </dd>
            <dt>Registered</dt>
            <dd>
              {when(s.createdAt)} by{" "}
              {s.registeredVia === "token"
                ? "the system itself (token)"
                : s.registeredVia === "external"
                  ? "an administrator, as an external product (no capabilities, events or MCP)"
                  : "an administrator"}
            </dd>
            {s.registeredVia !== "external" && (
              <>
                <dt>Signatures</dt>
                <dd>
                  {(s.manifest.tokenSigning ?? ["ML-DSA-65"])[0] === "ML-DSA-65" ? (
                    <>
                      ML-DSA-65 <span className="badge active">quantum safe</span>
                    </>
                  ) : (
                    <span title='ML-DSA-65 is the default; its manifest puts RS256 first in "tokenSigning" (docs/QUANTUM-SAFETY.md).'>
                      RS256{" "}
                      <span className="faint">(not quantum safe: its tokenSigning puts RS256 first)</span>
                    </span>
                  )}
                </dd>
              </>
            )}
          </dl>
        </div>
        {!first && (
          <div className="panel">
            <h2>Everything approved, by its exact name</h2>
            <Diff diff={allowed} showUnchanged />
          </div>
        )}
        {s.approved && s.status !== "pending" && s.registeredVia !== "external" && (
          <>
            {!!s.approved.requires?.length && <UsesPanel id={s.id} />}
            <CredentialsPanel id={s.id} signIn={!!s.approved.auth?.oidc} />
          </>
        )}
        <div className="panel">
          <h2>
            {s.registeredVia === "external"
              ? "Manifest (written in Atrium)"
              : "Manifest as read from the system"}
          </h2>
          <pre className="json">{JSON.stringify(s.manifest, null, 2)}</pre>
        </div>
      </details>
    </>
  );
}
