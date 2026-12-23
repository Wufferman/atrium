import { useCallback, useEffect, useState } from "react";
import { api, isDemo, setCsrf } from "./api.js";
import { AccountPage } from "./pages/Account.js";
import { EventsPage } from "./pages/Events.js";
import { NotificationsPage, SearchBox, SearchPage, StatusPage, TimelinePage } from "./pages/Services.js";
import { ConsentPage, LoginPage, SetupPage } from "./pages/Auth.js";
import { AppFrame, HomePage, PageLink, appPath } from "./pages/Home.js";
import { PeoplePage } from "./pages/People.js";
import { SystemPage } from "./pages/System.js";
import { SystemsPage } from "./pages/Systems.js";
import { TokensPage } from "./pages/Tokens.js";
import { Link, match, navigate, usePath } from "./router.js";
import type { Session, ShellSystem, SystemView } from "./types.js";
import { SystemIcon } from "./ui.js";
import { Brand, loadBranding } from "./branding.js";
import { BrandingPage } from "./pages/Branding.js";
import { AutomationEditor, AutomationsPage } from "./pages/Automations.js";

function NavLink({
  to,
  active,
  children,
  count,
}: {
  to: string;
  active: boolean;
  children: React.ReactNode;
  count?: number;
}) {
  return (
    <Link to={to} className={`nav-link${active ? " active" : ""}`}>
      {children}
      {count ? <span className="nav-count">{count}</span> : null}
    </Link>
  );
}

/** Where to go after signing in: back into a system's sign-in, if that is what sent the person here. */
function nextAfterLogin(): string | null {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && /^\/oidc-interaction\/[\w-]+$/.test(next) ? next : null;
}

export function App() {
  const [session, setSession] = useState<Session>();
  const [systems, setSystems] = useState<ShellSystem[]>([]);
  const [shellLoaded, setShellLoaded] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const [unread, setUnread] = useState(0);
  /** Systems opened in this visit, with the page they were opened at. They stay loaded, like tabs. */
  const [openApps, setOpenApps] = useState<Record<string, string>>({});
  /** A second system shown next to the current one, to compare. */
  const [side, setSide] = useState<string | null>(null);
  const path = usePath();
  const appMatch = path.match(/^\/apps\/([a-z][a-z0-9-]*)(\/.*)?$/);
  const appId = appMatch?.[1];
  const appPage = appMatch?.[2] ?? "";
  useEffect(() => {
    if (appId) setOpenApps((open) => (open[appId] === appPage ? open : { ...open, [appId]: appPage }));
  }, [appId, appPage]);

  const loadSession = useCallback(async () => {
    const s = await api.get<Session>("/api/session");
    setCsrf(s.csrf);
    if (s.user && !isDemo) {
      const next = nextAfterLogin();
      if (next) {
        window.location.href = next;
        return;
      }
    }
    setSession(s);
  }, []);
  const loadShell = useCallback(async () => {
    const r = await api.get<{ systems: ShellSystem[] }>("/api/shell").catch(() => ({ systems: [] }));
    setSystems(r.systems);
    setShellLoaded(true);
  }, []);
  const loadCounts = useCallback(async () => {
    const r = await api.get<{ systems: SystemView[] }>("/api/admin/systems").catch(() => ({ systems: [] }));
    setWaiting(r.systems.filter((s) => s.needsApproval).length);
    await loadShell();
  }, [loadShell]);

  const loadUnread = useCallback(async () => {
    const r = await api.get<{ unread: number }>("/api/notifications").catch(() => ({ unread: 0 }));
    setUnread(r.unread);
  }, []);

  useEffect(() => {
    void loadBranding();
    void loadSession();
  }, [loadSession]);
  useEffect(() => {
    if (!session?.user) return;
    void loadUnread();
    const t = setInterval(() => void loadUnread(), 60_000);
    return () => clearInterval(t);
  }, [session, loadUnread]);
  useEffect(() => {
    if (!session?.user) return;
    void loadShell();
    if (session.user.isAdmin) void loadCounts();
  }, [session, loadShell, loadCounts]);

  if (!session) return null;
  if (session.setupRequired) return <SetupPage onDone={loadSession} />;
  if (!session.user) return <LoginPage onDone={loadSession} />;
  const user = session.user;
  const consent = match("/authorize/:uid", path);
  if (consent) return <ConsentPage uid={consent.uid!} email={user.email} />;

  const logout = async () => {
    await api.post("/api/logout");
    await loadSession();
  };

  const openPath = (s: ShellSystem) =>
    openApps[s.id] !== undefined ? `/apps/${s.id}${openApps[s.id]}` : appPath(s);
  let page: React.ReactNode;
  let framed = false;
  let params: Record<string, string> | null;
  const appSystem = appMatch ? systems.find((s) => s.id === appMatch[1]) : undefined;

  if (user.mustChangePassword) page = <AccountPage user={user} onChange={loadSession} />;
  else if (path === "/") page = <HomePage user={user} systems={systems} />;
  else if (appMatch) {
    framed = !!appSystem;
    // The system itself is rendered below, kept loaded while the person visits other pages.
    page = appSystem ? null : !shellLoaded ? (
      <p className="muted">Loading…</p>
    ) : (
      <div className="panel">
        <h2>This system is not open to you</h2>
        <p className="muted">
          Either there is no system "{appMatch[1]}", it is not active yet, or you have no role in it. An
          administrator can give you a role under People{user.isAdmin ? " (you are one)" : ""}.
        </p>
        <Link to="/">Back to Home</Link>
      </div>
    );
  } else if (path === "/account") page = <AccountPage user={user} onChange={loadSession} />;
  else if (user.isAdmin && path === "/admin/systems") page = <SystemsPage onChange={loadCounts} />;
  else if (user.isAdmin && (params = match("/admin/systems/:id", path)))
    page = <SystemPage key={params.id} id={params.id!} onChange={loadCounts} />;
  else if (user.isAdmin && path === "/admin/people") page = <PeoplePage me={user.id} />;
  else if (user.isAdmin && path === "/admin/tokens") page = <TokensPage />;
  else if (path === "/notifications") page = <NotificationsPage onRead={loadUnread} />;
  else if (path === "/search") page = <SearchPage />;
  else if (path === "/status") page = <StatusPage isAdmin={user.isAdmin} />;
  else if (user.isAdmin && path === "/admin/audit") page = <TimelinePage />;
  else if (user.isAdmin && path === "/admin/events") page = <EventsPage />;
  else if (user.isAdmin && path === "/admin/branding") page = <BrandingPage />;
  else if (user.isAdmin && path === "/admin/automations") page = <AutomationsPage />;
  else if (user.isAdmin && (params = match("/admin/automations/:id", path)))
    page = <AutomationEditor key={params.id} id={params.id!} />;
  else
    page = (
      <p>
        Nothing here. <a onClick={() => navigate("/")}>Go home.</a>
      </p>
    );

  return (
    <div className={isDemo ? "app demo" : "app"}>
      {isDemo && (
        <div className="demo-banner">
          Demo: this runs entirely in your browser with sample systems. Nothing is sent anywhere.{" "}
          <a href="https://github.com/wufferman/atrium">Source on GitHub</a> ·{" "}
          <button
            className="link"
            style={{ color: "#fff", textDecoration: "underline" }}
            onClick={() =>
              void import("./demo/backend.js").then((m) => (m.resetDemo(), window.location.reload()))
            }
          >
            Reset the demo
          </button>
        </div>
      )}
      <div className="layout">
        <aside className="sidebar">
          <Brand />
          <SearchBox />
          <NavLink to="/" active={path === "/"}>
            Home
          </NavLink>
          <NavLink to="/notifications" active={path === "/notifications"} count={unread}>
            Notifications
          </NavLink>
          <NavLink to="/status" active={path === "/status"}>
            Status
          </NavLink>
          {systems.length > 0 && <div className="nav-section">Systems</div>}
          {systems.map((s) => {
            const here = appSystem?.id === s.id;
            const current = appMatch?.[2] ?? s.pages[0]?.path ?? "/";
            return (
              <div className="nav-system" key={s.id}>
                {s.embed === "link" && s.pages[0] ? (
                  <a className="nav-link" href={s.pages[0].url} target="_blank" rel="noreferrer">
                    <SystemIcon id={s.id} name={s.name} /> {s.name} ↗
                  </a>
                ) : (
                  <NavLink to={openPath(s)} active={here}>
                    <SystemIcon id={s.id} name={s.name} /> {s.name}
                  </NavLink>
                )}
                {here &&
                  s.pages.length > 1 &&
                  s.pages.map((p) => (
                    <PageLink
                      key={p.path}
                      system={s}
                      page={p}
                      className={`nav-sub${p.path === current ? " active" : ""}`}
                    />
                  ))}
              </div>
            );
          })}
          {user.isAdmin && (
            <>
              <div className="nav-section">Administration</div>
              <NavLink to="/admin/systems" active={path.startsWith("/admin/systems")} count={waiting}>
                Systems
              </NavLink>
              <NavLink to="/admin/people" active={path === "/admin/people"}>
                People
              </NavLink>
              <NavLink to="/admin/tokens" active={path === "/admin/tokens"}>
                Connect tokens
              </NavLink>
              <NavLink to="/admin/events" active={path === "/admin/events"}>
                Events
              </NavLink>
              <NavLink to="/admin/automations" active={path.startsWith("/admin/automations")}>
                Automations
              </NavLink>
              <NavLink to="/admin/audit" active={path === "/admin/audit"}>
                Audit timeline
              </NavLink>
              <NavLink to="/admin/branding" active={path === "/admin/branding"}>
                Branding
              </NavLink>
            </>
          )}
          <div className="sidebar-foot">
            <Link to="/account" className="who">
              {user.name}
            </Link>
            <div className="faint">{user.email}</div>
            <button className="link" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </aside>
        <main
          className={`main${framed ? " framed" : ""}${framed && side && side !== appSystem?.id ? " split" : ""}`}
        >
          {page}
          {Object.entries(openApps).map(([id, at]) => {
            const s = systems.find((x) => x.id === id);
            if (!s) return null;
            const main = appSystem?.id === id;
            const beside = !!appSystem && side === id && !main;
            const others = systems.filter((x) => x.id !== id && x.embed === "iframe" && x.pages.length);
            const tools = main ? (
              <select
                aria-label="Show another system side by side"
                value={side && side !== id ? side : ""}
                onChange={(e) => {
                  const other = e.target.value || null;
                  if (other) setOpenApps((open) => (other in open ? open : { ...open, [other]: "" }));
                  setSide(other);
                }}
              >
                <option value="">Side by side…</option>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            ) : beside ? (
              <button className="small" onClick={() => setSide(null)}>
                Close
              </button>
            ) : null;
            return (
              <div
                key={id}
                className="frame-host"
                style={{ display: main || beside ? "flex" : "none", order: main ? 0 : 1 }}
              >
                <AppFrame system={s} path={at || "/"} tools={tools} />
              </div>
            );
          })}
        </main>
      </div>
    </div>
  );
}
