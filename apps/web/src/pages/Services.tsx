import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api.js";
import { Link, navigate } from "../router.js";
import { atriumUrl, contextMenu, copy, type MenuItem } from "../contextmenu.js";
import { ErrorBox, PageHead, SystemIcon, useAction, useLoad, when } from "../ui.js";

// ----------------------------------------------------------------------------------------------- notifications
/** Right-click on a notification: open it here or in a new tab, mark it read without opening, copy its link. */
export function notificationMenu(
  n: NotificationView,
  open: (n: NotificationView) => void,
  markRead: () => void,
): MenuItem[] {
  const target = n.appPath ? atriumUrl(n.appPath) : n.link;
  const items: MenuItem[] = [];
  if (target) {
    items.push({ label: "Open", icon: "open", run: () => open(n) });
    items.push({
      label: "Open in a new tab",
      icon: "external",
      run: () => {
        if (!n.readAt) markRead();
        window.open(target, "_blank", "noopener");
      },
    });
  }
  if (!n.readAt) items.push({ label: "Mark as read", icon: "check", run: markRead });
  if (target) items.push({ label: "Copy link", icon: "copy", run: () => copy(target) });
  return items;
}

export interface NotificationView {
  id: string;
  system: string;
  systemName: string;
  title: string;
  body: string | null;
  severity: "info" | "low" | "medium" | "high" | "critical";
  link: string | null;
  appPath: string | null;
  createdAt: string;
  readAt: string | null;
}

const SEVERITY_BADGE = {
  info: "change",
  low: "change",
  medium: "pending",
  high: "error",
  critical: "error",
} as const;

export function NotificationsPage({ onRead }: { onRead: () => void }) {
  const { data, error, reload } = useLoad(() =>
    api.get<{ unread: number; notifications: NotificationView[] }>("/api/notifications"),
  );
  const act = useAction();
  const read = (ids?: string[]) =>
    act.run(
      async () => {
        await api.post("/api/notifications/read", ids ? { ids } : {});
        await reload();
        onRead();
      },
      ids ? undefined : "All marked as read",
    );
  const open = (n: NotificationView) => {
    if (!n.readAt) void read([n.id]);
    if (n.appPath) navigate(n.appPath);
    else if (n.link) window.open(n.link, "_blank", "noopener");
  };
  return (
    <>
      <PageHead title="Notifications" sub="What your systems want you to know. Newest first." />
      <ErrorBox error={error ?? act.error} />
      {!!data?.unread && (
        <div className="toolbar">
          <button onClick={() => void read()} disabled={act.busy}>
            Mark all {data.unread} as read
          </button>
        </div>
      )}
      <div className="panel flush">
        {data && !data.notifications.length && <p className="muted empty">Nothing yet.</p>}
        {data?.notifications.map((n) => (
          <button
            key={n.id}
            className={`notification${n.readAt ? "" : " unread"}`}
            onClick={() => open(n)}
            onContextMenu={contextMenu(() => notificationMenu(n, open, () => void read([n.id])), n.title)}
          >
            <SystemIcon id={n.system} name={n.systemName} />
            <div className="grow">
              <div className="n-head">
                <strong>{n.title}</strong>
                <span className={`badge ${SEVERITY_BADGE[n.severity]}`}>{n.severity}</span>
              </div>
              {n.body && <div className="muted">{n.body}</div>}
              <div className="faint">
                {n.systemName} · {when(n.createdAt)}
                {(n.appPath || n.link) && " · open"}
              </div>
            </div>
          </button>
        ))}
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------------ search
interface SearchGroup {
  system: string;
  name: string;
  ms: number;
  error?: string;
  results: { title: string; snippet?: string; type?: string; url: string; appPath: string | null }[];
}

const queryFromUrl = () => new URLSearchParams(window.location.search).get("q") ?? "";

export function SearchBox() {
  const [q, setQ] = useState(queryFromUrl);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
  };
  return (
    <form className="search-box" onSubmit={submit} role="search">
      <input
        type="search"
        placeholder="Search all systems"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Search all systems"
      />
    </form>
  );
}

export function SearchPage() {
  const [q, setQ] = useState(queryFromUrl);
  useEffect(() => {
    const on = () => setQ(queryFromUrl());
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const { data, error } = useLoad(
    () =>
      q
        ? api.get<{ q: string; groups: SearchGroup[] }>(`/api/search?q=${encodeURIComponent(q)}`)
        : Promise.resolve(null),
    [q],
  );
  const total = data?.groups.reduce((n, g) => n + g.results.length, 0) ?? 0;
  return (
    <>
      <PageHead
        title={q ? `Results for “${q}”` : "Search"}
        sub={
          data
            ? `${total} result${total === 1 ? "" : "s"} from ${data.groups.length} system${data.groups.length === 1 ? "" : "s"}. Each system shows only what you may see there.`
            : "Searches every system you use that offers search."
        }
      />
      <ErrorBox error={error} />
      {q && !data && !error && <p className="muted">Searching…</p>}
      {data && !data.groups.length && <p className="muted">None of your systems offers search yet.</p>}
      {data?.groups.map((g) => (
        <div className="panel" key={g.system}>
          <h2 className="with-icon">
            <SystemIcon id={g.system} name={g.name} /> {g.name}
            <span className="faint small">{g.ms} ms</span>
          </h2>
          {g.error && (
            <div className="note">
              {g.name} did not answer: {g.error}
            </div>
          )}
          {!g.error && !g.results.length && <p className="muted">No results.</p>}
          {g.results.map((r, i) => (
            <div className="result" key={i}>
              {r.appPath ? (
                <Link to={r.appPath}>{r.title}</Link>
              ) : (
                <a href={r.url} target="_blank" rel="noreferrer">
                  {r.title} ↗
                </a>
              )}
              {r.type && <span className="badge change small">{r.type}</span>}
              {r.snippet && <div className="muted">{r.snippet}</div>}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

// ------------------------------------------------------------------------------------------------------ status
type Health = "ok" | "degraded" | "down";
interface StatusView {
  id: string;
  name: string;
  version: string;
  monitored: boolean;
  status: Health | null;
  detail: string | null;
  checkedAt: string | null;
  ms: number | null;
  avgMs: number | null;
  uptime: number | null;
  hours: (Health | null)[];
}

const HEALTH_LABEL = { ok: "Up", degraded: "Degraded", down: "Down" } as const;
const HEALTH_BADGE = { ok: "active", degraded: "pending", down: "error" } as const;

export function StatusPage({ isAdmin }: { isAdmin: boolean }) {
  const { data, error, reload } = useLoad(() => api.get<{ systems: StatusView[] }>("/api/status"));
  const act = useAction();
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && void reload(), 60_000);
    return () => clearInterval(t);
  }, [reload]);
  const down = data?.systems.filter((s) => s.status === "down").length ?? 0;
  const degraded = data?.systems.filter((s) => s.status === "degraded").length ?? 0;
  return (
    <>
      <PageHead
        title="Status"
        sub={
          !data
            ? "Loading…"
            : down
              ? `${down} system${down > 1 ? "s are" : " is"} down.`
              : degraded
                ? `${degraded} system${degraded > 1 ? "s are" : " is"} degraded.`
                : "All systems are up."
        }
      />
      <ErrorBox error={error ?? act.error} />
      {isAdmin && (
        <div className="toolbar">
          <button
            disabled={act.busy}
            onClick={() =>
              void act.run(async () => {
                await api.post("/api/admin/status/check");
                await reload();
              }, "Checked every system")
            }
          >
            Check now
          </button>
          <span className="faint">Atrium checks every minute.</span>
        </div>
      )}
      <div className="panel flush">
        <table>
          <thead>
            <tr>
              <th>System</th>
              <th>Now</th>
              <th>Last 24 hours</th>
              <th>Uptime</th>
              <th>Response</th>
            </tr>
          </thead>
          <tbody>
            {data?.systems.map((s) => (
              <tr key={s.id}>
                <td>
                  <div className="with-icon">
                    <SystemIcon id={s.id} name={s.name} />
                    <div>
                      <div className="sys-name">{s.name}</div>
                      <div className="faint">{s.version}</div>
                    </div>
                  </div>
                </td>
                <td>
                  {!s.monitored ? (
                    <span className="faint">no health endpoint</span>
                  ) : s.status ? (
                    <>
                      <span className={`badge ${HEALTH_BADGE[s.status]}`}>{HEALTH_LABEL[s.status]}</span>
                      {s.detail && <div className="faint small">{s.detail}</div>}
                    </>
                  ) : (
                    <span className="faint">not checked yet</span>
                  )}
                </td>
                <td>
                  <div className="uptime" aria-label="Status per hour, oldest first">
                    {s.hours.map((h, i) => (
                      <span
                        key={i}
                        className={`hour ${h ?? "none"}`}
                        title={`${24 - i} h ago: ${h ? HEALTH_LABEL[h] : "no data"}`}
                      />
                    ))}
                  </div>
                </td>
                <td>{s.uptime === null ? "–" : `${s.uptime}%`}</td>
                <td className="muted">
                  {s.ms === null ? "–" : `${s.ms} ms`}
                  {s.avgMs !== null && <div className="faint small">avg {s.avgMs} ms</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------------- audit timeline
interface TimelineEvent {
  system: string;
  id: string;
  at: string;
  action: string;
  actor: string | null;
  target: string | null;
  outcome: string;
  details: unknown;
}

export function TimelinePage() {
  const [system, setSystem] = useState("");
  const { data, error } = useLoad(
    () =>
      api.get<{
        events: TimelineEvent[];
        sources: { system: string; pulledAt: string; error: string | null }[];
      }>(`/api/admin/timeline${system ? `?system=${encodeURIComponent(system)}` : ""}`),
    [system],
  );
  const failing = data?.sources.filter((s) => s.error) ?? [];
  return (
    <>
      <PageHead
        title="Audit timeline"
        sub="Atrium's own audit log and every system's audit events (audit@1), newest first. Systems are read every 5 minutes."
      />
      <ErrorBox error={error} />
      {failing.map((s) => (
        <div className="note" key={s.system}>
          Could not read {s.system}'s audit events ({when(s.pulledAt)}): {s.error}
        </div>
      ))}
      <div className="toolbar">
        <select value={system} onChange={(e) => setSystem(e.target.value)} aria-label="System">
          <option value="">All systems</option>
          <option value="atrium">Atrium</option>
          {data?.sources.map((s) => (
            <option key={s.system} value={s.system}>
              {s.system}
            </option>
          ))}
        </select>
      </div>
      <div className="panel flush">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>System</th>
              <th>Who</th>
              <th>What</th>
              <th>Target</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {data?.events.map((e) => (
              <tr key={`${e.system}:${e.id}`}>
                <td className="muted" title={e.at}>
                  {when(e.at)}
                </td>
                <td>{e.system}</td>
                <td>{e.actor ?? <span className="faint">–</span>}</td>
                <td>
                  <code>{e.action}</code>
                </td>
                <td>{e.target && e.target.length > 40 ? `${e.target.slice(0, 40)}…` : e.target}</td>
                <td>
                  <span className={`badge ${e.outcome === "success" ? "active" : "error"}`}>{e.outcome}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.events.length && <p className="muted empty">No events.</p>}
      </div>
    </>
  );
}
