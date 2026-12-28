/**
 * Smooth navigation inside Atrium (protocol "atrium-nav/1"), for a system's browser app. Browser only, no
 * dependencies: call `connectAtriumFrame()` once when the app starts.
 *
 * Without it Atrium reloads the system's frame for every page picked in Atrium, which flashes. With it:
 * - Atrium asks the app to go to a path (pathname + search + hash) and the app changes page the way its own links
 *   do, without reloading.
 * - The app tells Atrium where it is, so Atrium's address bar, links and back button follow the app.
 *
 * Messages, all `{ protocol: "atrium-nav/1", type, path? }` through `postMessage`:
 *   Atrium → app  hello            sent on every load of the frame; the app learns Atrium's origin from it
 *   app → Atrium  ready {path}     the app takes part; path is where it is now
 *   Atrium → app  navigate {path}  go there (a path on the app's own origin only)
 *   app → Atrium  location {path}  the app moved by itself (a link, a form, back/forward)
 *
 * Only messages from the window that frames the app count, and the app only ever answers the origin that said
 * hello. Going to a path of its own is no more than whoever frames the app can already do by setting the frame's
 * address, and who may frame it at all is the app's `frame-ancestors` policy.
 */
export const ATRIUM_NAV_PROTOCOL = "atrium-nav/1";

// The few browser objects used here, so the SDK still compiles for Node without the DOM library.
interface NavMessage {
  source: unknown;
  origin: string;
  data: unknown;
}
interface BrowserHistory {
  state: unknown;
  pushState(data: unknown, unused: string, url?: string | null): void;
  replaceState(data: unknown, unused: string, url?: string | null): void;
}
interface BrowserWindow {
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  location: { pathname: string; search: string; hash: string; href: string; replace(url: string): void };
  history: BrowserHistory;
  addEventListener(type: string, listener: (e: never) => void): void;
  removeEventListener(type: string, listener: (e: never) => void): void;
  dispatchEvent(event: unknown): boolean;
  PopStateEvent: new (type: string, init?: { state?: unknown }) => unknown;
}

export interface AtriumFrameOptions {
  /**
   * Show `path` (this app's pathname + search + hash) without reloading. Default: for a change of hash only,
   * `location.replace`; otherwise `history.replaceState` and a `popstate` event, which React Router, Vue Router,
   * Svelte and most routers follow. Atrium records the step in the browser's history itself, so replace, don't push.
   */
  navigate?: (path: string) => void;
}

/** Joins Atrium's navigation when the app is shown in an Atrium frame; does nothing otherwise. Returns a stop function. */
export function connectAtriumFrame(options: AtriumFrameOptions = {}): () => void {
  const window = (globalThis as { window?: BrowserWindow }).window;
  if (!window || window.parent === (window as unknown)) return () => {};
  const { location, history } = window;
  const here = () => location.pathname + location.search + location.hash;
  const go = options.navigate ?? ((path: string) => defaultNavigate(window, path));
  let atrium: string | null = null;
  let last = "";
  const post = (type: string, path: string) =>
    atrium && window.parent.postMessage({ protocol: ATRIUM_NAV_PROTOCOL, type, path }, atrium);
  const report = () => {
    const path = here();
    if (!atrium || path === last) return;
    last = path;
    post("location", path);
  };
  const onMessage = (e: NavMessage) => {
    const d = e.data as { protocol?: unknown; type?: unknown; path?: unknown } | null;
    if (e.source !== window.parent || !d || d.protocol !== ATRIUM_NAV_PROTOCOL) return;
    if (d.type === "hello") {
      atrium = e.origin;
      last = here();
      post("ready", last);
    } else if (d.type === "navigate" && e.origin === atrium && isOwnPath(d.path) && d.path !== here()) {
      last = d.path;
      go(d.path);
    }
  };
  // Routers move with pushState/replaceState: hear those too (after the router has finished the step).
  const wrap = (name: "pushState" | "replaceState") => {
    const original = history[name];
    history[name] = function (this: BrowserHistory, ...args: Parameters<BrowserHistory["pushState"]>) {
      original.apply(this, args);
      queueMicrotask(report);
    };
    return () => {
      history[name] = original;
    };
  };
  const unwrap = [wrap("pushState"), wrap("replaceState")];
  window.addEventListener("message", onMessage);
  window.addEventListener("popstate", report);
  window.addEventListener("hashchange", report);
  return () => {
    unwrap.forEach((f) => f());
    window.removeEventListener("message", onMessage);
    window.removeEventListener("popstate", report);
    window.removeEventListener("hashchange", report);
  };
}

/** A path on this origin: "/x", never "//host" or "/\host" (which browsers read as another host). */
function isOwnPath(p: unknown): p is string {
  return typeof p === "string" && p.startsWith("/") && !/^\/[/\\]/.test(p) && p.length < 4096;
}

function defaultNavigate(w: BrowserWindow, path: string) {
  const to = new URL(path, w.location.href);
  if (to.pathname === w.location.pathname && to.search === w.location.search) w.location.replace(to.href);
  else {
    w.history.replaceState(w.history.state, "", to.pathname + to.search + to.hash);
    w.dispatchEvent(new w.PopStateEvent("popstate", { state: w.history.state }));
  }
}
