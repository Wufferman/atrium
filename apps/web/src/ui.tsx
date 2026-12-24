import { Component, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { MdiIcon, isMdi } from "./mdi.js";
import { logoUrl, watchPending } from "./api.js";
import type { SystemView } from "./types.js";
import { toast, type ToastOptions } from "./toast.js";

export type ToastArgs = [string, ToastOptions];

/** Whether a CSS media query matches now, following changes (a phone turned, a window resized). */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

/** Grey lines that shimmer where content is on its way. */
export function Loading({ lines = 3 }: { lines?: number }) {
  return (
    <div className="skeleton" role="status" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}

/** A thin bar along the top while Atrium waits for the server (after a short pause, so quick requests show none). */
export function ProgressBar() {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  useEffect(() => {
    let wait: number | undefined;
    let hide: number | undefined;
    const stop = watchPending((n) => {
      window.clearTimeout(wait);
      if (n > 0) {
        window.clearTimeout(hide);
        wait = window.setTimeout(() => setState("busy"), 150);
      } else {
        setState((s) => (s === "busy" ? "done" : s));
        hide = window.setTimeout(() => setState("idle"), 350);
      }
    });
    return () => {
      stop();
      window.clearTimeout(wait);
      window.clearTimeout(hide);
    };
  }, []);
  return <div className={`progress ${state}`} aria-hidden />;
}

const COLORS = ["#3b5bdb", "#0c8599", "#6741d9", "#d9480f", "#2b8a3e", "#c2255c", "#1971c2", "#5f3dc4"];

/**
 * The icon each system shows when it is not its logo: an MDI icon the system declares or an administrator picked, and
 * the tile's colour. Filled from what Atrium loads (the shell, the admin list), so every SystemIcon follows it.
 */
const shownIcons = new Map<string, { icon?: string; color?: string }>();
let iconsVersion = 0;
const iconListeners = new Set<() => void>();
/** What a system shows, from the admin view of it. */
export const iconOfView = (s: SystemView) => ({
  id: s.id,
  icon: s.iconChoice?.icon ?? s.icon,
  color: s.iconChoice?.color,
});
export function setSystemIcons(list: { id: string; icon?: string; color?: string }[]) {
  let changed = false;
  for (const { id, icon, color } of list) {
    const was = shownIcons.get(id);
    if (was?.icon === icon && was?.color === color) continue;
    shownIcons.set(id, { icon, color });
    changed = true;
  }
  if (!changed) return;
  iconsVersion++;
  for (const l of iconListeners) l();
}
const subscribeIcons = (l: () => void) => {
  iconListeners.add(l);
  return () => iconListeners.delete(l);
};

/** Systems whose logo did not load in this visit, so they are not asked again. */
const noLogo = new Set<string>();

/**
 * A system's logo (its declared icon or favicon, served by Atrium), or its initial on a colour of its own when it has
 * none. `person` draws the initial only, for people.
 */
export function SystemIcon({
  id,
  name,
  big,
  person,
}: {
  id: string;
  name: string;
  big?: boolean;
  person?: boolean;
}) {
  const [failed, setFailed] = useState(() => person || noLogo.has(id));
  useSyncExternalStore(subscribeIcons, () => iconsVersion);
  const shown = person ? undefined : shownIcons.get(id);
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const color = shown?.color ?? COLORS[h % COLORS.length];
  // An MDI icon, declared or picked by an administrator, wins over the logo found on the system's pages.
  if (isMdi(shown?.icon))
    return (
      <span className={`sys-icon mdi-tile${big ? " big" : ""}`} style={{ background: color }} aria-hidden>
        <MdiIcon icon={shown.icon} fallback={name.slice(0, 1).toUpperCase()} />
      </span>
    );
  if (!failed)
    return (
      <img
        className={`sys-icon logo${big ? " big" : ""}`}
        src={logoUrl(id)}
        alt=""
        onError={() => {
          noLogo.add(id);
          setFailed(true);
        }}
      />
    );
  return (
    <span className={`sys-icon${big ? " big" : ""}`} style={{ background: color }} aria-hidden>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function StatusBadge({ system }: { system: SystemView }) {
  if (system.status === "pending") return <span className="badge pending">Awaiting approval</span>;
  if (system.status === "disabled") return <span className="badge disabled">Disabled</span>;
  if (system.needsApproval) return <span className="badge change">Change to approve</span>;
  if (system.lastError) return <span className="badge error">Active, last read failed</span>;
  return <span className="badge active">Active</span>;
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error-box">{error instanceof Error ? error.message : String(error)}</div>;
}

export function PageHead({
  title,
  sub,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {children && <div className="actions">{children}</div>}
    </div>
  );
}

export function when(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = new Date(iso);
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < -60) {
    const ahead = -s;
    if (ahead < 3600) return `in ${Math.round(ahead / 60)} min`;
    if (ahead < 86400) return `in ${Math.round(ahead / 3600)} h`;
  }
  if (s < 60 && s > -60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Loads data, with reload and error state. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const reload = useCallback(() => load().then(setData, setError), deps);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload, setData };
}

/** Runs an action, tracking busy and error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  /** `done` is a toast to show on success, or makes one from the result (undefined for none). */
  const run = async <T,>(
    fn: () => Promise<T>,
    done?: string | ToastArgs | ((result: T) => string | ToastArgs | undefined),
  ): Promise<T | undefined> => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await fn();
      const message = typeof done === "function" ? done(result) : done;
      if (typeof message === "string") toast(message);
      else if (message) toast(message[0], message[1]);
      return result;
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

/**
 * Keeps a page that fails from taking the whole of Atrium with it: the sidebar stays, and the page says what went
 * wrong. The commonest cause is a new version of Atrium: a tab opened before it asks for files that are gone, and a
 * reload fixes it. Moving to another page clears the error.
 */
export class PageBoundary extends Component<{ resetKey: string; children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: undefined });
  }
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const updated =
      /dynamically imported module|Failed to fetch|Importing a module script failed|ChunkLoadError/i.test(
        error.message,
      );
    return (
      <div className="panel page-error" role="alert">
        <h2>{updated ? "Atrium has been updated" : "This page ran into a problem"}</h2>
        <p className="muted">
          {updated
            ? "This tab is from before the update. Reload it to get the new version."
            : "The rest of Atrium still works. Reloading often helps; if it keeps happening, tell your administrator."}
        </p>
        {!updated && <pre className="faint small">{error.message}</pre>}
        <button className="primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
