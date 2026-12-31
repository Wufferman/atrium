import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { api, isDemo, setCsrf, whenSignedOut } from "./api.js";
import { AccountPage } from "./pages/Account.js";
import {
  ArrangeSidebar,
  SystemTree,
  hideSystem,
  resolve,
  toggleFolder,
  useSidebarLayout,
} from "./sidebar.js";
import { NotificationsPage, SearchBox, SearchPage, StatusPage, TimelinePage } from "./pages/Services.js";
import { ConsentPage, LoginPage, SetupPage } from "./pages/Auth.js";
import { AppFrame, HomePage, PageLink, appPath } from "./pages/Home.js";
import { Link, match, navigate, usePath } from "./router.js";
import type { Session, ShellSystem, SystemView } from "./types.js";
import { Loading, PageBoundary, SystemIcon, iconOfView, setSystemIcons, useMediaQuery } from "./ui.js";
import { Icon, type IconName } from "./icons.js";
import { Brand, loadBranding, useBranding } from "./branding.js";
import { HoverCard } from "./hover.js";
import { toast } from "./toast.js";
import type { NotificationView } from "./pages/Services.js";
import {
  ContextMenuHost,
  ShellContext,
  contextMenu,
  systemMenu,
  type MenuItem,
  type ShellActions,
} from "./contextmenu.js";
import { NotificationsPeek, StatusPeek, SystemMenu } from "./peeks.js";

// Administration pages load when first opened: most people never see them.
const EventsPage = lazy(() => import("./pages/Events.js").then((m) => ({ default: m.EventsPage })));
const PeoplePage = lazy(() => import("./pages/People.js").then((m) => ({ default: m.PeoplePage })));
const SystemPage = lazy(() => import("./pages/System.js").then((m) => ({ default: m.SystemPage })));
const SystemsPage = lazy(() => import("./pages/Systems.js").then((m) => ({ default: m.SystemsPage })));
const TokensPage = lazy(() => import("./pages/Tokens.js").then((m) => ({ default: m.TokensPage })));
const BrandingPage = lazy(() => import("./pages/Branding.js").then((m) => ({ default: m.BrandingPage })));
const AutomationsPage = lazy(() =>
  import("./pages/Automations.js").then((m) => ({ default: m.AutomationsPage })),
);
const AutomationEditor = lazy(() =>
  import("./pages/Automations.js").then((m) => ({ default: m.AutomationEditor })),
);

function NavLink({
  to,
  active,
  icon,
  lead,
  label,
  count,
  tip,
  onContextMenu,
}: {
  onContextMenu?: React.MouseEventHandler;
  to: string;
  active: boolean;
  icon?: IconName;
  /** Shown before the label instead of an icon (a system's logo). */
  lead?: React.ReactNode;
  label: string;
  count?: number;
  /** Show the label as a tooltip (the sidebar is collapsed to icons). */
  tip?: boolean;
}) {
  return (
    <Link
      to={to}
      className={`nav-link${active ? " active" : ""}`}
      title={tip ? label : undefined}
      onContextMenu={onContextMenu}
    >
      {lead ?? (icon && <Icon name={icon} />)}
      <span className="nav-label">{label}</span>
      {/* Keyed by the number, so a change replays its small "pop". */}
      {count ? (
        <span key={count} className="nav-count">
          {count}
        </span>
      ) : null}
    </Link>
  );
}

/** The administration menu: four places, some with a second page, shown as tabs on the page itself. */
const ADMIN: { icon: IconName; label: string; pages: [path: string, label: string][] }[] = [
  {
    icon: "systems",
    label: "Systems",
    pages: [
      ["/admin/systems", "Systems"],
      ["/admin/tokens", "Connect tokens"],
    ],
  },
  { icon: "people", label: "People", pages: [["/admin/people", "People"]] },
  {
    icon: "automations",
    label: "Automations",
    pages: [
      ["/admin/automations", "Automations"],
      ["/admin/events", "Events"],
    ],
  },
  {
    icon: "settings",
    label: "Settings",
    pages: [
      ["/admin/branding", "Branding"],
      ["/admin/audit", "Audit timeline"],
    ],
  },
];

function AdminTabs({ path }: { path: string }) {
  const at = ADMIN.find((a) => a.pages.length > 1 && a.pages.some(([to]) => to === path));
  if (!at) return null;
  return (
    <nav className="page-tabs" aria-label={at.label}>
      {at.pages.map(([to, label]) => (
        <Link
          key={to}
          to={to}
          className={to === path ? "active" : ""}
          aria-current={to === path ? "page" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

const COLLAPSED_KEY = "atrium.sidebar.collapsed";

const PAGE_TITLES: [string, string][] = [
  ["/notifications", "Notifications"],
  ["/status", "Status"],
  ["/account", "Account"],
  ["/admin/systems", "Systems"],
  ["/admin/people", "People"],
  ["/admin/tokens", "Connect tokens"],
  ["/admin/events", "Events"],
  ["/admin/automations", "Automations"],
  ["/admin/audit", "Audit timeline"],
  ["/admin/branding", "Branding"],
];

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
  /** The person's own arrangement of the systems in the sidebar, and whether they are arranging it now. */
  const sidebar = useSidebarLayout(!!session?.user);
  const [arranging, setArranging] = useState(false);
  /** The sidebar shrunk to icons; remembered in this browser. */
  // Without a choice yet, narrow windows start with it collapsed.
  const [collapsedChoice, setCollapsed] = useState(() => {
    const stored = localStorage.getItem(COLLAPSED_KEY);
    return stored === null ? window.innerWidth < 900 : stored === "1";
  });
  // On a phone the sidebar is a drawer, opened from the top bar, always with names: icons alone would take a sixth of
  // the screen for good, and with names there would be no room left for the page.
  const phone = useMediaQuery("(max-width: 760px)");
  const [drawer, setDrawer] = useState(false);
  const collapsed = collapsedChoice && !phone;
  const toggleSidebar = useCallback(() => {
    setCollapsed((c) => {
      localStorage.setItem(COLLAPSED_KEY, c ? "0" : "1");
      return !c;
    });
  }, []);
  // "/" jumps to search, "[" collapses or expands the sidebar (not while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest("input, textarea, select, [contenteditable]"))
        return;
      if (e.key === "[") toggleSidebar();
      else if (e.key === "/") {
        const box = document.querySelector<HTMLInputElement>(".search-box input");
        if (box && box.offsetParent) {
          e.preventDefault();
          box.focus();
        } else if (box) {
          e.preventDefault();
          navigate("/search");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);
  const path = usePath();
  // The drawer closes when a page is picked in it, and with Escape.
  useEffect(() => setDrawer(false), [path]);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);
  const appMatch = path.match(/^\/apps\/([a-z][a-z0-9-]*)(\/.*)?$/);
  const appId = appMatch?.[1];
  const appPage = appMatch?.[2] ?? "";
  useEffect(() => {
    if (appId) setOpenApps((open) => (open[appId] === appPage ? open : { ...open, [appId]: appPage }));
  }, [appId, appPage]);

  const loadSession = useCallback(async () => {
    const s = await api.get<Session>("/api/session");
    setCsrf(s.csrf);
    if (s.user && !s.user.mustChangePassword && !isDemo) {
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
    setSystemIcons(r.systems.map((x) => ({ id: x.id, icon: x.icon, color: x.iconColor })));
    setSystems(r.systems);
    setShellLoaded(true);
  }, []);
  const loadCounts = useCallback(async () => {
    const r = await api.get<{ systems: SystemView[] }>("/api/admin/systems").catch(() => ({ systems: [] }));
    setSystemIcons(r.systems.map(iconOfView));
    setWaiting(r.systems.filter((s) => s.needsApproval).length);
    await loadShell();
  }, [loadShell]);

  // Notifications already seen in this tab; one that is new since the last look is told of in a toast.
  const seen = useRef<Set<string> | null>(null);
  const loadUnread = useCallback(async () => {
    const r = await api
      .quiet<{ unread: number; notifications: NotificationView[] }>("/api/notifications?limit=20")
      .catch(() => ({ unread: 0, notifications: [] as NotificationView[] }));
    setUnread(r.unread);
    const known = seen.current;
    seen.current = new Set([...(known ?? []), ...r.notifications.map((n) => n.id)]);
    if (!known) return; // the first look: nothing is new yet
    const fresh = r.notifications.filter((n) => !n.readAt && !known.has(n.id));
    for (const n of fresh.slice(0, 2)) {
      const opens = n.appPath || n.link;
      toast(n.title, {
        kind: "info",
        detail: `${n.systemName} · ${n.severity}`,
        action: opens
          ? {
              label: "Open",
              run: () => {
                void api.post("/api/notifications/read", { ids: [n.id] }).then(() => loadUnreadRef.current());
                if (n.appPath) navigate(n.appPath);
                else window.open(n.link!, "_blank", "noopener");
              },
            }
          : undefined,
      });
    }
    if (fresh.length > 2)
      toast(`${fresh.length - 2} more new notifications`, {
        kind: "info",
        action: { label: "Show", run: () => navigate("/notifications") },
      });
  }, []);
  const loadUnreadRef = useRef(loadUnread);

  useEffect(() => {
    void loadBranding();
    void loadSession();
  }, [loadSession]);
  // The session ended while the page was open: back to the sign-in page, saying why.
  useEffect(() => {
    let told = false;
    whenSignedOut(() => {
      if (!told) toast("Your session has ended", { kind: "info", detail: "Sign in again to go on." });
      told = true;
      void loadSession().then(() => (told = false));
    });
  }, [loadSession]);
  useEffect(() => {
    if (!session?.user) return;
    void loadUnread();
    // A hidden tab does not poll; it looks again when it is shown.
    const t = setInterval(() => document.visibilityState === "visible" && void loadUnread(), 60_000);
    // Look again as soon as the person comes back to the tab.
    const back = () => document.visibilityState === "visible" && void loadUnread();
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", back);
    };
  }, [session, loadUnread]);
  useEffect(() => {
    if (!session?.user) return;
    void loadShell();
    if (session.user.isAdmin) void loadCounts();
  }, [session, loadShell, loadCounts]);
  // Each new page fades in (restarted without remounting the page).
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    el.classList.remove("enter");
    void el.offsetWidth;
    el.classList.add("enter");
  }, [path]);
  // Name each browser tab after what it shows, so several Atrium tabs can be told apart.
  const brandName = useBranding().name;
  useEffect(() => {
    const app = path.match(/^\/apps\/([a-z][a-z0-9-]*)(\/.*)?$/);
    let label: string | undefined;
    if (app) {
      const s = systems.find((x) => x.id === app[1]);
      const page = s?.pages.find((p) => p.path === (app[2] ?? "/")) ?? s?.pages[0];
      label = s ? (page && s.pages.length > 1 ? `${page.label} · ${s.name}` : s.name) : undefined;
    } else if (path === "/search") {
      const q = new URLSearchParams(window.location.search).get("q");
      label = q ? `Search: ${q}` : "Search";
    } else {
      label = PAGE_TITLES.find(([prefix]) => (prefix === "/" ? path === "/" : path.startsWith(prefix)))?.[1];
    }
    document.title = label && path !== "/" ? `${label} · ${brandName}` : brandName;
  }, [path, systems, brandName]);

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
      <Loading />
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
  else if (path === "/status") page = <StatusPage isAdmin={user.isAdmin} systems={systems} />;
  else if (user.isAdmin && path === "/admin/audit") page = <TimelinePage />;
  else if (user.isAdmin && path === "/admin/events") page = <EventsPage />;
  else if (user.isAdmin && path === "/admin/branding") page = <BrandingPage />;
  else if (user.isAdmin && path === "/admin/automations") page = <AutomationsPage />;
  else if (user.isAdmin && (params = match("/admin/automations/:id", path)))
    page = <AutomationEditor key={params.id} id={params.id!} />;
  else
    page = (
      <p>
        Nothing here. <Link to="/">Go home.</Link>
      </p>
    );

  const shell: ShellActions = {
    current: appSystem?.embed === "iframe" ? appSystem : undefined,
    openBeside: (s, pagePath) => {
      setOpenApps((open) => ({ ...open, [s.id]: pagePath === "/" ? "" : pagePath }));
      setSide(s.id);
    },
    isAdmin: user.isAdmin,
  };

  /** One system in the sidebar: its link, its hover card, and its pages when it is open. */
  const renderSystem = (s: ShellSystem) => {
    const here = appSystem?.id === s.id;
    const current = appMatch?.[2] ?? s.pages[0]?.path ?? "/";
    // A framed system can be shown beside the one open now.
    const besideOf =
      !phone && appSystem && appSystem.id !== s.id && appSystem.embed === "iframe" && s.embed === "iframe"
        ? appSystem
        : undefined;
    return (
      <div className="nav-system" key={s.id}>
        {/* Hover lists the system's pages, so any of them is one click away (or opens beside, or in a new tab). */}
        <HoverCard
          // The open system already lists its pages below its name.
          disabled={here && !collapsed && s.pages.length > 1}
          card={() => (
            <SystemMenu
              system={s}
              besideOf={besideOf}
              onBeside={(pagePath) => shell.openBeside(s, pagePath)}
            />
          )}
        >
          {s.embed === "link" && s.pages[0] ? (
            <a
              className="nav-link"
              href={s.pages[0].url}
              target="_blank"
              rel="noreferrer"
              onContextMenu={contextMenu(() => sidebarMenu(s), s.name)}
            >
              <SystemIcon id={s.id} name={s.name} /> <span className="nav-label">{s.name} ↗</span>
            </a>
          ) : (
            <NavLink
              to={openPath(s)}
              active={here}
              lead={<SystemIcon id={s.id} name={s.name} />}
              label={s.name}
              onContextMenu={contextMenu(() => sidebarMenu(s), s.name)}
            />
          )}
        </HoverCard>
        {here &&
          !collapsed &&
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
  };
  const sidebarMenu = (s: ShellSystem): MenuItem[] => [
    ...systemMenu(shell, s),
    "-",
    {
      label: "Hide from sidebar",
      icon: "eyeoff",
      run: () => hideSystem(sidebar.layout, systems, s.id, sidebar.save),
    },
    {
      label: "Arrange sidebar…",
      icon: "folder",
      run: () => {
        if (collapsed) toggleSidebar();
        setArranging(true);
      },
    },
  ];

  return (
    <ShellContext.Provider value={shell}>
      <ContextMenuHost />
      <div className={isDemo ? "app demo" : "app"}>
        {isDemo && (
          <div className="demo-banner">
            <span className="long">
              Demo: this runs entirely in your browser with sample systems. Nothing is sent anywhere.{" "}
            </span>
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
        {phone && (
          <header className="topbar">
            <button
              className="topbar-btn"
              aria-label="Open the menu"
              aria-expanded={drawer}
              aria-controls="sidebar"
              onClick={() => setDrawer(true)}
            >
              <Icon name="menu" />
            </button>
            <Link to="/" className="topbar-brand">
              <Brand />
            </Link>
            <Link to="/search" className="topbar-btn" aria-label="Search">
              <Icon name="search" />
            </Link>
            <Link to="/notifications" className="topbar-btn" aria-label={`Notifications, ${unread} unread`}>
              <Icon name="bell" />
              {unread > 0 && <span className="topbar-count">{unread > 99 ? "99+" : unread}</span>}
            </Link>
          </header>
        )}
        <div className={`layout${collapsed ? " collapsed" : ""}${phone ? " phone" : ""}`}>
          {phone && drawer && (
            <div className="drawer-backdrop" onClick={() => setDrawer(false)} aria-hidden />
          )}
          <aside
            id="sidebar"
            className={`sidebar${phone && drawer ? " open" : ""}`}
            aria-label="Navigation"
            // Off screen, the closed drawer is out of the tab order and hidden from screen readers.
            inert={phone && !drawer ? true : undefined}
          >
            {/* The toggle sits by the name, where it is seen; "[" does the same from the keyboard. */}
            <div className="sidebar-head">
              <Brand />
              {phone ? (
                <button className="collapse-btn" onClick={() => setDrawer(false)} aria-label="Close the menu">
                  <Icon name="close" />
                </button>
              ) : (
                <button
                  className="collapse-btn"
                  onClick={toggleSidebar}
                  title={collapsed ? "Show names (press [)" : "Only icons (press [)"}
                  aria-label={collapsed ? "Expand the sidebar" : "Collapse the sidebar to icons"}
                  aria-expanded={!collapsed}
                >
                  <Icon name={collapsed ? "expand" : "sidebar"} />
                </button>
              )}
            </div>
            <SearchBox />
            {collapsed && (
              <NavLink to="/search" active={path === "/search"} icon="search" label="Search (/)" tip />
            )}
            <NavLink to="/" active={path === "/"} icon="home" label="Home" tip={collapsed} />
            {/* Hover shows the newest notifications and every system's state, without leaving the page. */}
            <HoverCard card={() => <NotificationsPeek onChanged={() => void loadUnread()} />}>
              <NavLink
                to="/notifications"
                active={path === "/notifications"}
                icon="bell"
                label="Notifications"
                count={unread}
              />
            </HoverCard>
            <HoverCard card={() => <StatusPeek />}>
              <NavLink to="/status" active={path === "/status"} icon="status" label="Status" />
            </HoverCard>
            {/* A system without pages (a bridge, say) has nothing to open, so it has no place in the sidebar. */}
            {systems.some((s) => s.pages.length) && (
              <div className="nav-section with-action">
                <span>Systems</span>
                {!collapsed && !arranging && (
                  <button
                    className="section-btn"
                    onClick={() => setArranging(true)}
                    title="Arrange the sidebar: folders, order, hidden systems"
                  >
                    Arrange
                  </button>
                )}
              </div>
            )}
            {arranging && !collapsed ? (
              <ArrangeSidebar
                layout={sidebar.layout}
                systems={systems}
                onChange={(next) => sidebar.save(next)}
                onDone={() => setArranging(false)}
              />
            ) : (
              <SystemTree
                nodes={resolve(sidebar.layout, systems)}
                collapsed={collapsed}
                activeId={appSystem?.id}
                renderSystem={renderSystem}
                onToggle={(id) => sidebar.save(toggleFolder(sidebar.layout, id), sidebar.layout)}
              />
            )}
            {user.isAdmin && (
              <>
                <div className="nav-section">Administration</div>
                {ADMIN.map(({ icon, label, pages }) => (
                  <NavLink
                    key={label}
                    to={pages[0]![0]}
                    active={pages.some(([to]) => path === to || path.startsWith(`${to}/`))}
                    icon={icon}
                    label={label}
                    count={label === "Systems" ? waiting : undefined}
                    tip={collapsed}
                  />
                ))}
              </>
            )}
            <div className="sidebar-foot">
              {collapsed ? (
                <>
                  <NavLink to="/account" active={path === "/account"} icon="account" label={user.name} tip />
                  <button className="nav-link" title="Sign out" onClick={() => void logout()}>
                    <Icon name="signout" />
                  </button>
                </>
              ) : (
                <>
                  <Link to="/account" className="who">
                    {user.name}
                  </Link>
                  <div className="faint">{user.email}</div>
                  <button className="link" onClick={() => void logout()}>
                    Sign out
                  </button>
                </>
              )}
            </div>
          </aside>
          <main
            className={`main${framed ? " framed" : ""}${framed && side && side !== appSystem?.id && !phone ? " split" : ""}`}
          >
            <div className="page" ref={pageRef}>
              <PageBoundary resetKey={path}>
                <Suspense fallback={<Loading lines={4} />}>
                  {user.isAdmin && <AdminTabs path={path} />}
                  {page}
                </Suspense>
              </PageBoundary>
            </div>
            {Object.entries(openApps).map(([id, at]) => {
              const s = systems.find((x) => x.id === id);
              if (!s) return null;
              const main = appSystem?.id === id;
              const beside = !!appSystem && side === id && !main && !phone;
              const others = systems.filter((x) => x.id !== id && x.embed === "iframe" && x.pages.length);
              // Two systems side by side do not fit on a phone.
              const tools =
                main && !phone ? (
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
                  <AppFrame
                    system={s}
                    path={at || "/"}
                    tools={tools}
                    onLocation={(p) => {
                      const to = p === "/" ? "" : p;
                      setOpenApps((open) => (open[id] === to ? open : { ...open, [id]: to }));
                      // The system took the step in the browser's history already: Atrium's address follows it.
                      if (main) navigate(`/apps/${id}${to}`, { replace: true });
                    }}
                  />
                </div>
              );
            })}
          </main>
        </div>
      </div>
    </ShellContext.Provider>
  );
}
