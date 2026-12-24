/** Hover cards: a look at notifications, status, a system's pages or a pending approval, without leaving the page. */
import { api } from "./api.js";
import { Icon } from "./icons.js";
import { PageLink, appPath } from "./pages/Home.js";
import { notificationMenu, type NotificationView } from "./pages/Services.js";
import { contextMenu } from "./contextmenu.js";
import { Link, navigate } from "./router.js";
import type { ShellSystem, SystemDetail } from "./types.js";
import { SystemIcon, useLoad, when } from "./ui.js";

/** The URL of an Atrium page, for opening it in a new browser tab. */
const atriumUrl = (path: string) => `${import.meta.env.BASE_URL}${path.slice(1)}`;

/** A system's pages: open one here, beside the system already open, or in a new Atrium tab. */
export function SystemMenu({
  system: s,
  besideOf,
  onBeside,
}: {
  system: ShellSystem;
  /** The system open now, when this one can be shown beside it. */
  besideOf?: ShellSystem;
  onBeside: (pagePath: string) => void;
}) {
  const framed = s.embed !== "link";
  return (
    <div className="peek">
      <div className="peek-head">
        <SystemIcon id={s.id} name={s.name} />
        <strong>{s.name}</strong>
        {!framed && <span className="faint">opens in a new tab</span>}
      </div>
      <ul className="peek-list">
        {s.pages.map((p) => (
          <li key={p.path} className="peek-row">
            <PageLink system={s} page={p} className="peek-item" />
            {framed && besideOf && (
              <button
                className="icon-btn"
                title={`Open beside ${besideOf.name}`}
                aria-label={`Open ${p.label} beside ${besideOf.name}`}
                onClick={() => onBeside(p.path)}
              >
                <Icon name="split" />
              </button>
            )}
            {framed && (
              <a
                className="icon-btn"
                href={atriumUrl(appPath(s, p.path))}
                target="_blank"
                rel="noreferrer"
                title="Open in a new Atrium tab"
                aria-label={`Open ${p.label} in a new tab`}
              >
                <Icon name="external" />
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const DOT = { info: "info", low: "info", medium: "warn", high: "bad", critical: "bad" } as const;

/** The newest notifications; opening one marks it read. */
export function NotificationsPeek({ onChanged }: { onChanged: () => void }) {
  const { data, reload } = useLoad(() =>
    api.quiet<{ unread: number; notifications: NotificationView[] }>("/api/notifications"),
  );
  const read = async (ids?: string[]) => {
    await api.post("/api/notifications/read", ids ? { ids } : {});
    onChanged();
    await reload();
  };
  const open = (n: NotificationView) => {
    if (!n.readAt) void read([n.id]);
    if (n.appPath) navigate(n.appPath);
    else if (n.link) window.open(n.link, "_blank", "noopener");
  };
  const list = data?.notifications.slice(0, 5) ?? [];
  return (
    <div className="peek wide">
      <div className="peek-head">
        <strong>Notifications</strong>
        <span className="faint">{data ? `${data.unread} unread` : "Loading…"}</span>
      </div>
      {data && !list.length && <p className="faint peek-empty">Nothing yet.</p>}
      <ul className="peek-list">
        {list.map((n) => {
          // A read notification that links nowhere has nothing to do on a click, so it is not a button.
          const Row = n.appPath || n.link || !n.readAt ? "button" : "div";
          return (
            <li key={n.id}>
              <Row
                className={`peek-item notice${n.readAt ? "" : " unread"}${Row === "div" ? " still" : ""}`}
                onClick={Row === "button" ? () => open(n) : undefined}
                onContextMenu={contextMenu(() => notificationMenu(n, open, () => void read([n.id])), n.title)}
              >
                <span className={`dot ${DOT[n.severity]}`} aria-label={n.severity} />
                <span className="grow">
                  <span className="notice-title">{n.title}</span>
                  <span className="faint">
                    {n.systemName} · {when(n.createdAt)}
                  </span>
                </span>
              </Row>
            </li>
          );
        })}
      </ul>
      <div className="peek-foot">
        {!!data?.unread && (
          <button className="link" onClick={() => void read()}>
            Mark all read
          </button>
        )}
        <Link to="/notifications">All notifications</Link>
      </div>
    </div>
  );
}

type Health = "ok" | "degraded" | "down";
const HEALTH = { ok: ["ok", "Up"], degraded: ["warn", "Degraded"], down: ["bad", "Down"] } as const;

/** Every system's state now. */
export function StatusPeek() {
  const { data } = useLoad(() =>
    api.quiet<{
      systems: {
        id: string;
        name: string;
        status: Health | null;
        detail: string | null;
        ms: number | null;
      }[];
    }>("/api/status"),
  );
  return (
    <div className="peek wide">
      <div className="peek-head">
        <strong>Status</strong>
        {!data && <span className="faint">Loading…</span>}
      </div>
      <ul className="peek-list">
        {data?.systems.map((s) => (
          <li key={s.id} className="peek-row status-row">
            <SystemIcon id={s.id} name={s.name} />
            <span className="grow">{s.name}</span>
            {s.status ? (
              <span className="state">
                <span className={`dot ${HEALTH[s.status][0]}`} />
                {HEALTH[s.status][1]}
                {s.ms !== null && <span className="faint"> {s.ms} ms</span>}
              </span>
            ) : (
              <span className="faint">not monitored</span>
            )}
            {s.detail && s.status !== "ok" && <span className="status-detail faint">{s.detail}</span>}
          </li>
        ))}
      </ul>
      <div className="peek-foot">
        <Link to="/status">Status page</Link>
      </div>
    </div>
  );
}

/** What a system asks for and is not approved yet. */
export function ApprovalPeek({ id }: { id: string }) {
  const { data, error } = useLoad(
    () => api.quiet<{ system: SystemDetail }>(`/api/admin/systems/${id}`),
    [id],
  );
  const s = data?.system;
  const asked = s?.diff.filter((d) => d.added.length || d.changed.length) ?? [];
  return (
    <div className="peek wide">
      <div className="peek-head">
        <strong>{s ? (s.approvedHash ? "Asks for more" : "Asks to join") : "Loading…"}</strong>
      </div>
      {error ? <p className="faint peek-empty">Could not load the request.</p> : null}
      {asked.map((d) => (
        <div key={d.category} className="peek-section">
          <div className="peek-label">{d.label}</div>
          <ul>
            {d.added.map((g) => (
              <li key={g.key}>+ {g.text}</li>
            ))}
            {d.changed.map((c) => (
              <li key={c.to.key}>
                {c.from.text} → {c.to.text}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {s && !asked.length && <p className="faint peek-empty">Only cosmetic changes.</p>}
      <div className="peek-foot">
        <Link to={`/admin/systems/${id}`}>Review and approve</Link>
      </div>
    </div>
  );
}
