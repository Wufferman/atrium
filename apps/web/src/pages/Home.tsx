import { Link, navigate } from "../router.js";
import { useEffect, useRef, useState } from "react";
import { atriumUrl, contextMenu, copy, systemMenu, useShell, type MenuItem } from "../contextmenu.js";
import type { ShellSystem, User } from "../types.js";
import { PageHead, SystemIcon } from "../ui.js";
import { Icon } from "../icons.js";
import { api } from "../api.js";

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
  const shell = useShell();
  const menu = contextMenu(() => systemMenu(shell, system, page.path), `${system.name}: ${page.label}`);
  if (system.embed === "link") {
    return (
      <a className={className} href={page.url} target="_blank" rel="noreferrer" onContextMenu={menu}>
        {page.label} ↗
      </a>
    );
  }
  return (
    <Link className={className} to={appPath(system, page.path)} onContextMenu={menu}>
      {page.label}
    </Link>
  );
}

interface AttentionItem {
  system: string;
  name: string;
  title: string;
  detail?: string;
  severity: "info" | "low" | "medium" | "high" | "critical";
  url: string | null;
  appPath: string | null;
}
const ATTENTION_SHOWN = 6;

/** What someone should look at now, from every system; nothing at all when there is nothing. */
function Attention() {
  const [items, setItems] = useState<AttentionItem[]>([]);
  const [all, setAll] = useState(false);
  useEffect(() => {
    // Home works without it: a failed round is simply tried again.
    const load = () =>
      document.visibilityState === "visible" &&
      void api
        .get<{ items: AttentionItem[] }>("/api/attention")
        .then((r) => setItems(r.items))
        .catch(() => undefined);
    load();
    const t = setInterval(load, 60_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);
  if (!items.length) return null;
  return (
    <section className="panel flush attention" aria-label="Needs your attention">
      <h2>
        Needs your attention <span className="count">{items.length}</span>
      </h2>
      <ul>
        {(all ? items : items.slice(0, ATTENTION_SHOWN)).map((i, n) => {
          const body = (
            <>
              <span className={`sev ${i.severity}`} title={`Severity: ${i.severity}`} />
              <SystemIcon id={i.system} name={i.name} />
              <span className="what">
                <span className="title">{i.title}</span>
                {i.detail && <span className="faint">{i.detail}</span>}
              </span>
              <span className="from faint">{i.name}</span>
            </>
          );
          return (
            <li key={`${i.system} ${n} ${i.title}`}>
              {i.appPath ? (
                <Link to={i.appPath}>{body}</Link>
              ) : i.url ? (
                <a href={i.url} target="_blank" rel="noreferrer">
                  {body}
                </a>
              ) : (
                <div>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
      {items.length > ATTENTION_SHOWN && (
        <button type="button" className="link more" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
    </section>
  );
}

export function HomePage({ user, systems }: { user: User; systems: ShellSystem[] }) {
  const shell = useShell();
  return (
    <>
      <PageHead title={`Hello, ${greetingName(user)}`} sub="Everything you have access to, in one place." />
      <Attention />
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
                  <a
                    className="sys card-open"
                    href={first.url}
                    target="_blank"
                    rel="noreferrer"
                    onContextMenu={contextMenu(() => systemMenu(shell, s), s.name)}
                  >
                    {head}
                  </a>
                ) : (
                  <Link
                    className="sys card-open"
                    to={appPath(s, first.path)}
                    onContextMenu={contextMenu(() => systemMenu(shell, s), s.name)}
                  >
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
  onLocation,
}: {
  system: ShellSystem;
  path: string;
  tools?: React.ReactNode;
  /** The system moved by itself (a link inside it, back/forward): where it is now, as a page path. */
  onLocation?: (path: string) => void;
}) {
  const shell = useShell();
  const [reloads, setReloads] = useState(0);
  // Which frame has finished loading: a bar runs along its top until then.
  const [loaded, setLoaded] = useState("");
  const nav = useFrameNavigation(system, path, onLocation);
  // A product added by an administrator may refuse to be shown inside other sites, and a page cannot tell that a
  // frame was refused. So its frame says, once, what to do if it stays empty.
  const hintKey = `atrium.frame-hint.${system.id}`;
  const [hint, setHint] = useState(() => !!system.external && !localStorage.getItem(hintKey));
  const page = system.pages.find((p) => p.path === path) ?? system.pages[0];
  if (!page) return <p className="muted">{system.name} has no pages you can open.</p>;
  const url = page.path === path ? page.url : new URL(path, system.baseUrl).href;
  const here = appPath(system, path);
  // The bar above a framed system: reload it (the system's own page, not Atrium), copy or open this view elsewhere.
  const menu = contextMenu((): MenuItem[] => {
    const items: MenuItem[] = [
      {
        label: "Reload this page",
        icon: "reload",
        run: () => {
          nav.reset(url);
          setReloads((n) => n + 1);
        },
      },
      { label: "Copy link to this view", icon: "copy", run: () => copy(atriumUrl(here)) },
      {
        label: "Open in a new Atrium tab",
        icon: "external",
        run: () => void window.open(atriumUrl(here), "_blank"),
      },
      "-",
      {
        label: `Open ${system.name} on its own`,
        icon: "external",
        run: () => void window.open(url, "_blank", "noopener"),
      },
      { label: `Copy ${system.name}'s own link`, icon: "copy", run: () => copy(url) },
    ];
    if (shell.isAdmin)
      items.push("-", {
        label: "Manage system",
        icon: "systems",
        run: () => navigate(`/admin/systems/${system.id}`),
      });
    return items;
  }, `${system.name}: ${page.label}`);
  return (
    <>
      <div className="frame-bar" onContextMenu={menu}>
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
      {hint && (
        <div className="frame-hint" role="note">
          <Icon name="alert" />
          <span>
            Empty, or “refused to connect”? {system.name} may not allow being shown inside other sites.{" "}
            <a href={url} target="_blank" rel="noreferrer">
              Open it in a new tab ↗
            </a>
            {shell.isAdmin && (
              <>
                {" "}
                · or <Link to={`/admin/systems/${system.id}`}>set it to always open in a new tab</Link>
              </>
            )}
          </span>
          <button
            className="icon-btn"
            aria-label="Hide this note"
            title="Hide this note"
            onClick={() => {
              localStorage.setItem(hintKey, "1");
              setHint(false);
            }}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
      {loaded !== `${nav.src}#${reloads}` && (
        <div className="frame-loading" role="status" aria-label={`Loading ${system.name}`} />
      )}
      <iframe
        key={reloads}
        ref={nav.ref}
        className={`system-frame${loaded === `${nav.src}#${reloads}` ? " loaded" : ""}`}
        onLoad={() => {
          setLoaded(`${nav.src}#${reloads}`);
          nav.loaded();
        }}
        src={nav.src}
        title={`${system.name}: ${page.label}`}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
        referrerPolicy="no-referrer"
      />
    </>
  );
}

const NAV = "atrium-nav/1";
/** Where a system's page address points, as the frame reports its own place: pathname + search + hash. */
const placeOf = (u: URL) => u.pathname + u.search + u.hash;

/**
 * Moves a system's frame without reloading it, when the system takes part in Atrium's frame navigation
 * (@atrium/sdk/frame, protocol "atrium-nav/1"): Atrium says hello on every load, the system answers ready, then
 * Atrium sends navigate and the system reports location. A system that never answers is moved the old way, by
 * pointing the frame at the new address. The frame element itself stays: no blank flash between pages.
 */
function useFrameNavigation(system: ShellSystem, path: string, onLocation?: (path: string) => void) {
  const target = () => {
    const page = system.pages.find((p) => p.path === path);
    return page ? page.url : new URL(path, system.baseUrl).href;
  };
  const [src, setSrc] = useState(target);
  const ref = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  // The page path the frame is at (as far as Atrium knows), so a step the frame reported is not sent back to it.
  const at = useRef(path);
  const latest = useRef({ system, onLocation });
  latest.current = { system, onLocation };
  const origin = new URL(src).origin;

  useEffect(() => {
    if (at.current === path) return;
    at.current = path;
    const url = new URL(target());
    const win = ref.current?.contentWindow;
    if (ready.current && win && url.origin === origin)
      win.postMessage({ protocol: NAV, type: "navigate", path: placeOf(url) }, origin);
    else setSrc(url.href);
    // Only a new page path moves the frame.
  }, [path]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { protocol?: unknown; type?: unknown; path?: unknown } | null;
      if (e.source !== ref.current?.contentWindow || e.origin !== origin) return;
      if (!d || d.protocol !== NAV || typeof d.path !== "string" || !d.path.startsWith("/")) return;
      if (d.type !== "ready" && d.type !== "location") return;
      if (d.type === "ready") ready.current = true;
      // Back to a page path: a listed page whose address is this place, else the place itself.
      const { system: s, onLocation: report } = latest.current;
      const listed = s.pages.find((p) => {
        const u = new URL(p.url, s.baseUrl);
        return u.origin === origin && placeOf(u) === d.path;
      });
      const pagePath = listed?.path ?? d.path;
      if (pagePath === at.current) return;
      at.current = pagePath;
      report?.(pagePath);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin]);

  return {
    src,
    ref,
    /** On every load: forget what the last document could do, and ask the new one. */
    loaded: () => {
      ready.current = false;
      ref.current?.contentWindow?.postMessage({ protocol: NAV, type: "hello" }, origin);
    },
    reset: (url: string) => {
      ready.current = false;
      setSrc(url);
    },
  };
}

/** The first name to greet; for an account named only by its e-mail address, the part before the @. */
export function greetingName(user: { name: string; email: string }): string {
  const name = user.name.trim();
  if (name && !name.includes("@")) return name.split(/\s+/)[0]!;
  const local = (name || user.email).split("@")[0]!.split(/[._+-]/)[0] ?? "";
  return local ? local[0]!.toUpperCase() + local.slice(1) : user.email;
}
