import { Link } from "../router.js";
import type { ShellSystem, User } from "../types.js";
import { PageHead, SystemIcon } from "../ui.js";

export function appPath(s: ShellSystem, pagePath = s.pages[0]?.path ?? "/") {
  return `/apps/${s.id}${pagePath === "/" ? "" : pagePath}`;
}

export function PageLink({
  system,
  page,
  className,
}: {
  system: ShellSystem;
  page: ShellSystem["pages"][number];
  className: string;
}) {
  if (system.embed === "link") {
    return (
      <a className={className} href={page.url} target="_blank" rel="noreferrer">
        {page.label} ↗
      </a>
    );
  }
  return (
    <Link className={className} to={appPath(system, page.path)}>
      {page.label}
    </Link>
  );
}

export function HomePage({ user, systems }: { user: User; systems: ShellSystem[] }) {
  return (
    <>
      <PageHead
        title={`Hello, ${user.name.split(" ")[0]}`}
        sub="Everything you have access to, in one place."
      />
      {systems.length === 0 ? (
        <div className="panel empty">
          You have no access to any system yet.{" "}
          {user.isAdmin ? (
            <Link to="/admin/systems">Add and approve systems</Link>
          ) : (
            "Ask an administrator for a role."
          )}
        </div>
      ) : (
        <div className="cards">
          {systems.map((s) => (
            <div className="card" key={s.id}>
              {(() => {
                const head = (
                  <>
                    <SystemIcon id={s.id} name={s.name} />
                    <div>
                      <div className="sys-name">
                        {s.name}
                        {s.pages[0] && (
                          <span className="open-hint" aria-hidden>
                            {s.embed === "link" ? "↗" : "→"}
                          </span>
                        )}
                      </div>
                      <div className="faint">{s.roles.length ? s.roles.join(", ") : "open to everyone"}</div>
                    </div>
                  </>
                );
                // The head opens the system's first page, the way its logo and name suggest.
                const first = s.pages[0];
                if (!first) return <div className="sys">{head}</div>;
                return s.embed === "link" ? (
                  <a className="sys card-open" href={first.url} target="_blank" rel="noreferrer">
                    {head}
                  </a>
                ) : (
                  <Link className="sys card-open" to={appPath(s, first.path)}>
                    {head}
                  </Link>
                );
              })()}
              {s.description && <p>{s.description}</p>}
              <div className="chips">
                {s.pages.map((p) => (
                  <PageLink key={p.path} system={s} page={p} className="chip" />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function AppFrame({
  system,
  path,
  tools,
}: {
  system: ShellSystem;
  path: string;
  tools?: React.ReactNode;
}) {
  const page = system.pages.find((p) => p.path === path) ?? system.pages[0];
  if (!page) return <p className="muted">{system.name} has no pages you can open.</p>;
  const url = page.path === path ? page.url : new URL(path, system.baseUrl).href;
  return (
    <>
      <div className="frame-bar">
        <SystemIcon id={system.id} name={system.name} />
        <div className="crumb">
          {system.name}
          <span>/</span>
          {page.label}
        </div>
        <div className="frame-tools">
          {tools}
          <a
            href={`${import.meta.env.BASE_URL}${appPath(system, path).slice(1)}`}
            target="_blank"
            rel="noreferrer"
            title="Another Atrium tab with this view"
          >
            New Atrium tab
          </a>
          <a href={url} target="_blank" rel="noreferrer" title={`${system.name} on its own`}>
            Open {system.name} alone ↗
          </a>
        </div>
      </div>
      <iframe
        key={url}
        className="system-frame"
        src={url}
        title={`${system.name}: ${page.label}`}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
        referrerPolicy="no-referrer"
      />
    </>
  );
}
