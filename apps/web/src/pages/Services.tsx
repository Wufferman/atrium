import { Fragment, useEffect, useState, type FormEvent } from "react";
import { api } from "../api.js";
import { Link, navigate } from "../router.js";
import { atriumUrl, contextMenu, copy, systemMenu, useShell, type MenuItem } from "../contextmenu.js";
import type { ShellSystem } from "../types.js";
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
        {data?.notifications.map((n) => {
          // A read notification that links nowhere has nothing to do on a click, so it is not a button.
          const Row = n.appPath || n.link || !n.readAt ? "button" : "div";
          return (
            <Row
              key={n.id}
              className={`notification${n.readAt ? "" : " unread"}${Row === "div" ? " still" : ""}`}
              onClick={Row === "button" ? () => open(n) : undefined}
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
            </Row>
          );
        })}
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
  bucketHours: number;
}
interface StatusCheck {
  at: string;
  status: Health;
  ms: number | null;
  detail: string | null;
}
interface StatusIncident {
  status: "degraded" | "down";
  from: string;
  to: string | null;
  detail: string | null;
  checks: number;
}
type Range = "24h" | "7d";
type Filter = "all" | "down" | "degraded" | "ok" | "unchecked";
type SortKey = "name" | "status" | "uptime" | "ms";

const HEALTH_LABEL = { ok: "Up", degraded: "Degraded", down: "Down" } as const;
const HEALTH_BADGE = { ok: "active", degraded: "pending", down: "error" } as const;
const SEVERITY = { down: 0, degraded: 1, ok: 2 } as const;
const severityOf = (s: StatusView) => (s.status ? SEVERITY[s.status] : 3);

/** "14:00–15:00" or "Mon 06:00–12:00" for a bar on the status page, i counted from the oldest. */
function bucketLabel(i: number, count: number, hours: number) {
  const end = Date.now() - (count - 1 - i) * hours * 3600_000;
  const from = new Date(end - hours * 3600_000);
  const t = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = hours >= 6 ? `${from.toLocaleDateString([], { weekday: "short" })} ` : "";
  return `${day}${t(from)}–${t(new Date(end))}`;
}

const duration = (from: string, to: string | null) => {
  const min = Math.max(1, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 60_000));
  return min < 60
    ? `${min} min`
    : min < 2880
      ? `${Math.round(min / 6) / 10} h`
      : `${Math.round(min / 1440)} days`;
};

export function StatusPage({ isAdmin, systems }: { isAdmin: boolean; systems: ShellSystem[] }) {
  const [range, setRange] = useState<Range>("24h");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "status", desc: false });
  const [find, setFind] = useState("");
  const [open, setOpen] = useState<{ id: string; bucket?: number } | null>(null);
  const { data, error, reload } = useLoad(
    () => api.get<{ systems: StatusView[] }>(`/api/status?range=${range}`),
    [range],
  );
  const act = useAction();
  const shell = useShell();
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && void reload(), 60_000);
    return () => clearInterval(t);
  }, [reload]);

  const all = data?.systems ?? [];
  const count = (f: Filter) =>
    f === "all" ? all.length : all.filter((s) => (f === "unchecked" ? !s.status : s.status === f)).length;
  const down = count("down");
  const degraded = count("degraded");
  const shown = all
    .filter((s) => filter === "all" || (filter === "unchecked" ? !s.status : s.status === filter))
    .filter((s) => !find || `${s.name} ${s.id}`.toLowerCase().includes(find.toLowerCase()))
    .sort((a, z) => {
      const by = {
        name: () => a.name.localeCompare(z.name),
        status: () => severityOf(a) - severityOf(z) || a.name.localeCompare(z.name),
        uptime: () => (a.uptime ?? 101) - (z.uptime ?? 101),
        ms: () => (a.ms ?? Infinity) - (z.ms ?? Infinity),
      }[sort.key]();
      return sort.desc ? -by : by;
    });
  const sortBy = (key: SortKey) => setSort((s) => ({ key, desc: s.key === key ? !s.desc : false }));
  const th = (key: SortKey, label: string) => (
    <th aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}>
      <button className="sort" onClick={() => sortBy(key)}>
        {label}
        <span className="sort-mark" aria-hidden>
          {sort.key === key ? (sort.desc ? "▾" : "▴") : ""}
        </span>
      </button>
    </th>
  );
  const checkNow = (system?: string) =>
    void act.run(
      async () => {
        await api.post("/api/admin/status/check", system ? { system } : {});
        await reload();
      },
      system ? `Checked ${all.find((s) => s.id === system)?.name ?? system}` : "Checked every system",
    );
  const toggle = (id: string, bucket?: number) =>
    setOpen((o) =>
      o?.id === id && o.bucket === bucket ? null : { id, ...(bucket !== undefined ? { bucket } : {}) },
    );
  const FILTERS: [Filter, string][] = [
    ["all", "All"],
    ["down", "Down"],
    ["degraded", "Degraded"],
    ["ok", "Up"],
    ["unchecked", "Not checked"],
  ];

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
      <div className="toolbar status-tools">
        <div className="segmented" role="group" aria-label="Show">
          {FILTERS.filter(([f]) => f === "all" || count(f) > 0).map(([f, label]) => (
            <button
              key={f}
              className={filter === f ? "on" : ""}
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
            >
              {f !== "all" && f !== "unchecked" && <span className={`dot ${f}`} aria-hidden />}
              {label} <span className="faint">{count(f)}</span>
            </button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label="Period">
          {(["24h", "7d"] as const).map((r) => (
            <button
              key={r}
              className={range === r ? "on" : ""}
              aria-pressed={range === r}
              onClick={() => setRange(r)}
            >
              {r === "24h" ? "24 hours" : "7 days"}
            </button>
          ))}
        </div>
        {all.length > 6 && (
          <input
            type="search"
            placeholder="Find a system"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            aria-label="Find a system"
          />
        )}
        <span className="grow" />
        {isAdmin && (
          <>
            <span className="faint">Checked every minute.</span>
            <button disabled={act.busy} onClick={() => checkNow()}>
              Check all now
            </button>
          </>
        )}
      </div>
      <div className="panel flush">
        <table className="status-table">
          <thead>
            <tr>
              {th("name", "System")}
              {th("status", "Now")}
              <th>{range === "24h" ? "Last 24 hours" : "Last 7 days"}</th>
              {th("uptime", "Uptime")}
              {th("ms", "Response")}
              <th aria-label="Details" />
            </tr>
          </thead>
          <tbody>
            {shown.map((s) => {
              const sys = systems.find((x) => x.id === s.id);
              const expanded = open?.id === s.id;
              return (
                <Fragment key={s.id}>
                  <tr
                    className={`srow${expanded ? " open" : ""}`}
                    onClick={(e) => {
                      if (!(e.target as HTMLElement).closest("button, a")) toggle(s.id);
                    }}
                    onContextMenu={
                      sys
                        ? contextMenu(
                            () => [
                              ...systemMenu(shell, sys),
                              ...(isAdmin && s.monitored
                                ? ([
                                    "-",
                                    { label: "Check now", icon: "reload", run: () => checkNow(s.id) },
                                  ] as MenuItem[])
                                : []),
                            ],
                            s.name,
                          )
                        : undefined
                    }
                  >
                    <td>
                      <div className="with-icon">
                        <SystemIcon id={s.id} name={s.name} />
                        <div>
                          {sys?.pages[0] && sys.embed !== "link" ? (
                            <Link className="sys-name" to={`/apps/${s.id}`}>
                              {s.name}
                            </Link>
                          ) : (
                            <div className="sys-name">{s.name}</div>
                          )}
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
                          {s.detail && <div className="faint small clamp">{s.detail}</div>}
                          {s.checkedAt && <div className="faint small">{when(s.checkedAt)}</div>}
                        </>
                      ) : (
                        <span className="faint">not checked yet</span>
                      )}
                    </td>
                    <td>
                      <div
                        className="uptime"
                        aria-label={`Status per ${s.bucketHours === 1 ? "hour" : `${s.bucketHours} hours`}, oldest first`}
                      >
                        {s.hours.map((h, i) => (
                          <button
                            key={i}
                            className={`hour ${h ?? "none"}${expanded && open?.bucket === i ? " picked" : ""}`}
                            title={`${bucketLabel(i, s.hours.length, s.bucketHours)}: ${h ? HEALTH_LABEL[h] : "no data"}`}
                            aria-label={`${bucketLabel(i, s.hours.length, s.bucketHours)}: ${h ? HEALTH_LABEL[h] : "no data"}`}
                            disabled={!h}
                            onClick={() => toggle(s.id, i)}
                          />
                        ))}
                      </div>
                    </td>
                    <td>{s.uptime === null ? "–" : `${s.uptime}%`}</td>
                    <td className="muted">
                      {s.ms === null ? "–" : `${s.ms} ms`}
                      {s.avgMs !== null && <div className="faint small">avg {s.avgMs} ms</div>}
                    </td>
                    <td>
                      <button
                        className="ghost icon-only"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "Hide" : "Show"} ${s.name}'s history`}
                        onClick={() => toggle(s.id)}
                      >
                        <span className={`chev${expanded ? " down" : ""}`} aria-hidden>
                          ›
                        </span>
                      </button>
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="srow-detail">
                      <td colSpan={6}>
                        <StatusDetail
                          view={s}
                          range={range}
                          bucket={open?.bucket}
                          onBucket={(b) => setOpen({ id: s.id, ...(b !== undefined ? { bucket: b } : {}) })}
                          sys={sys}
                          canCheck={isAdmin && s.monitored}
                          onCheck={() => checkNow(s.id)}
                          busy={act.busy}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {data && !shown.length && (
          <p className="muted empty">
            {all.length ? "No system matches." : "No systems yet."}{" "}
            {(filter !== "all" || find) && (
              <button
                className="link"
                onClick={() => {
                  setFilter("all");
                  setFind("");
                }}
              >
                Show all
              </button>
            )}
          </p>
        )}
      </div>
    </>
  );
}

/** A system's response times, incidents and checks, under its row on the status page. */
function StatusDetail(props: {
  view: StatusView;
  range: Range;
  bucket: number | undefined;
  onBucket: (b: number | undefined) => void;
  sys: ShellSystem | undefined;
  canCheck: boolean;
  onCheck: () => void;
  busy: boolean;
}) {
  const { view, range, bucket } = props;
  const { data, error } = useLoad(
    () =>
      api.quiet<{ checks: StatusCheck[]; incidents: StatusIncident[] }>(
        `/api/status/${encodeURIComponent(view.id)}?range=${range}`,
      ),
    [view.id, range, view.checkedAt],
  );
  const bucketMs = view.bucketHours * 3600_000;
  const span = view.hours.length * bucketMs;
  const start = Date.now() - span;
  const inBucket = (at: string) =>
    bucket === undefined ||
    (Date.parse(at) >= start + bucket * bucketMs && Date.parse(at) < start + (bucket + 1) * bucketMs);
  const checks = (data?.checks ?? []).filter((c) => inBucket(c.at));
  const incidents = (data?.incidents ?? []).filter(
    (i) =>
      bucket === undefined ||
      (Date.parse(i.from) < start + (bucket + 1) * bucketMs &&
        (i.to === null || Date.parse(i.to) >= start + bucket * bucketMs)),
  );
  return (
    <div className="status-detail-body">
      <div className="status-detail-head">
        <strong>
          {bucket === undefined
            ? `${view.name}, ${range === "24h" ? "last 24 hours" : "last 7 days"}`
            : `${view.name}, ${bucketLabel(bucket, view.hours.length, view.bucketHours)}`}
        </strong>
        {bucket !== undefined && (
          <button className="link" onClick={() => props.onBucket(undefined)}>
            Whole period
          </button>
        )}
        <span className="grow" />
        {props.canCheck && (
          <button disabled={props.busy} onClick={props.onCheck}>
            Check now
          </button>
        )}
        {props.sys?.pages[0] && props.sys.embed !== "link" && (
          <button onClick={() => navigate(`/apps/${view.id}`)}>Open {view.name}</button>
        )}
      </div>
      <ErrorBox error={error} />
      {!view.monitored && (
        <p className="muted">{view.name} declares no health endpoint, so Atrium cannot check it.</p>
      )}
      {data && view.monitored && (
        <>
          <ResponseChart
            checks={data.checks}
            start={start}
            span={span}
            bucket={
              bucket === undefined ? undefined : [start + bucket * bucketMs, start + (bucket + 1) * bucketMs]
            }
          />
          <div className="status-columns">
            <div>
              <h3>Incidents</h3>
              {!incidents.length && <p className="muted">None in this period.</p>}
              <ul className="incidents">
                {incidents.map((i) => (
                  <li key={i.from}>
                    <span className={`badge ${HEALTH_BADGE[i.status]}`}>{HEALTH_LABEL[i.status]}</span>{" "}
                    <strong>
                      {i.to ? duration(i.from, i.to) : `for ${duration(i.from, null)}, still going`}
                    </strong>
                    <div className="faint small">
                      {new Date(i.from).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
                      {i.to && ` – ${new Date(i.to).toLocaleTimeString([], { timeStyle: "short" })}`}
                    </div>
                    {i.detail && <div className="muted small">{i.detail}</div>}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3>
                Checks{" "}
                {checks.length > 12 && <span className="faint small">latest 12 of {checks.length}</span>}
              </h3>
              {!checks.length && <p className="muted">No checks in this period.</p>}
              <table className="compact">
                <tbody>
                  {checks
                    .slice(-12)
                    .reverse()
                    .map((c) => (
                      <tr key={c.at}>
                        <td className="muted" title={c.at}>
                          {new Date(c.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
                        </td>
                        <td>
                          <span className={`dot ${c.status}`} aria-hidden /> {HEALTH_LABEL[c.status]}
                        </td>
                        <td className="muted">{c.ms === null ? "–" : `${c.ms} ms`}</td>
                        <td className="faint small">{c.detail}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Response time per check as a line, with the checks that were not ok marked, and hover for a single value. */
function ResponseChart(props: {
  checks: StatusCheck[];
  start: number;
  span: number;
  bucket?: [number, number];
}) {
  const [hover, setHover] = useState<StatusCheck | null>(null);
  const W = 720;
  const H = 96;
  const timed = props.checks.filter((c) => c.ms !== null);
  const max = Math.max(50, ...timed.map((c) => c.ms!)) * 1.15;
  const x = (at: string) => ((Date.parse(at) - props.start) / props.span) * W;
  const y = (ms: number) => H - (ms / max) * H;
  const line = timed.map((c, i) => `${i ? "L" : "M"}${x(c.at).toFixed(1)},${y(c.ms!).toFixed(1)}`).join("");
  const pick = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = props.start + ((e.clientX - r.left) / r.width) * props.span;
    let best: StatusCheck | null = null;
    for (const c of props.checks)
      if (!best || Math.abs(Date.parse(c.at) - t) < Math.abs(Date.parse(best.at) - t)) best = c;
    setHover(best);
  };
  if (!props.checks.length) return null;
  return (
    <div className="response-chart">
      <div className="chart-label faint small">
        {hover
          ? `${new Date(hover.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })} · ${HEALTH_LABEL[hover.status]}${hover.ms === null ? "" : ` · ${hover.ms} ms`}`
          : `Response time, up to ${Math.round(max / 1.15)} ms`}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Response time over the period"
        onMouseMove={pick}
        onMouseLeave={() => setHover(null)}
      >
        {props.bucket && (
          <rect
            className="chart-bucket"
            x={((props.bucket[0] - props.start) / props.span) * W}
            width={((props.bucket[1] - props.bucket[0]) / props.span) * W}
            y={0}
            height={H}
          />
        )}
        {props.checks
          .filter((c) => c.status !== "ok")
          .map((c) => (
            <rect key={c.at} className={`chart-bad ${c.status}`} x={x(c.at) - 1} width={3} y={0} height={H} />
          ))}
        <path d={line} className="chart-line" vectorEffect="non-scaling-stroke" />
        {hover && (
          <line
            className="chart-cursor"
            x1={x(hover.at)}
            x2={x(hover.at)}
            y1={0}
            y2={H}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
    </div>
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
