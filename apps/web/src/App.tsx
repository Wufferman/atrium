import { useCallback, useEffect, useState } from "react";
import { api, isDemo, setCsrf } from "./api.js";
import { AuditPage } from "./pages/Audit.js";
import { LoginPage, SetupPage } from "./pages/Auth.js";
import { SystemPage } from "./pages/System.js";
import { SystemsPage } from "./pages/Systems.js";
import { TokensPage } from "./pages/Tokens.js";
import { Link, match, navigate, usePath } from "./router.js";
import type { Session, SystemView } from "./types.js";
import { Logo } from "./ui.js";

function NavLink({
  to,
  path,
  children,
  count,
}: {
  to: string;
  path: string;
  children: React.ReactNode;
  count?: number;
}) {
  const active = path === to || path.startsWith(`${to}/`);
  return (
    <Link to={to} className={`nav-link${active ? " active" : ""}`}>
      {children}
      {count ? <span className="nav-count">{count}</span> : null}
    </Link>
  );
}

export function App() {
  const [session, setSession] = useState<Session>();
  const [waiting, setWaiting] = useState(0);
  const path = usePath();

  const loadSession = useCallback(async () => {
    const s = await api.get<Session>("/api/session");
    setCsrf(s.csrf);
    setSession(s);
  }, []);
  const loadCounts = useCallback(async () => {
    const r = await api.get<{ systems: SystemView[] }>("/api/admin/systems").catch(() => ({ systems: [] }));
    setWaiting(r.systems.filter((s) => s.needsApproval).length);
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);
  useEffect(() => {
    if (session?.user?.isAdmin) void loadCounts();
  }, [session, loadCounts]);

  if (!session) return null;
  if (session.setupRequired) return <SetupPage onDone={loadSession} />;
  if (!session.user) return <LoginPage onDone={loadSession} />;

  const logout = async () => {
    await api.post("/api/logout");
    await loadSession();
  };

  let page: React.ReactNode;
  let params: Record<string, string> | null;
  if (path === "/" || path === "/systems") page = <SystemsPage onChange={loadCounts} />;
  else if ((params = match("/systems/:id", path)))
    page = <SystemPage key={params.id} id={params.id!} onChange={loadCounts} />;
  else if (path === "/tokens") page = <TokensPage />;
  else if (path === "/audit") page = <AuditPage />;
  else
    page = (
      <p>
        Nothing here. <a onClick={() => navigate("/")}>Go to the start page.</a>
      </p>
    );

  return (
    <>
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
          <div className="brand">
            <Logo /> Atrium
          </div>
          <div className="nav-section">Administration</div>
          <NavLink to="/systems" path={path === "/" ? "/systems" : path} count={waiting}>
            Systems
          </NavLink>
          <NavLink to="/tokens" path={path}>
            Registration tokens
          </NavLink>
          <NavLink to="/audit" path={path}>
            Audit log
          </NavLink>
          <div className="sidebar-foot">
            <div className="who">{session.user.name}</div>
            <div className="faint">{session.user.email}</div>
            <button className="link" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </aside>
        <main className="main">{page}</main>
      </div>
    </>
  );
}
