/**
 * Right-click menus for Atrium's own things: systems, pages, notifications, rows. Elsewhere, and with Shift held, the
 * browser's own menu stays. The keyboard's menu key (or Shift+F10) opens it on the focused item.
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { Icon, type IconName } from "./icons.js";
import { navigate } from "./router.js";
import { toast } from "./toast.js";
import type { ShellSystem } from "./types.js";

export type MenuItem =
  | {
      label: string;
      icon?: IconName;
      /** A message to show once done, such as "Link copied". */
      run: () => void | string | Promise<void | string>;
      danger?: boolean;
    }
  | "-";

interface Open {
  x: number;
  y: number;
  title?: string;
  items: MenuItem[];
  /** Opened by a button, so without the right-click tip. */
  button?: boolean;
}

let show: (o: Open) => void = () => {};

/** A handler for onContextMenu that opens a menu of `items()` (built on demand, so it reflects the current state). */
export function contextMenu(items: () => MenuItem[], title?: string) {
  return (e: MouseEvent) => {
    if (e.shiftKey) return; // the browser's own menu
    const list = items().filter(
      (x, i, all) => x !== "-" || (i > 0 && i < all.length - 1 && all[i - 1] !== "-"),
    );
    if (!list.length) return;
    e.preventDefault();
    e.stopPropagation();
    let { clientX: x, clientY: y } = e;
    // Opened from the keyboard: place it under the focused element.
    if (x === 0 && y === 0) {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      x = r.left + 12;
      y = r.bottom;
    }
    show({ x, y, title, items: list });
  };
}

/** The "⋯" button that holds a page's rarer actions. */
export function MoreButton({ items, title }: { items: () => MenuItem[]; title: string }) {
  return (
    <button
      aria-haspopup="menu"
      aria-label={`More actions for ${title}`}
      title="More actions"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        show({ x: r.right - 220, y: r.bottom + 4, title, items: items(), button: true });
      }}
    >
      ⋯
    </button>
  );
}

/** Copies `text`, saying so in a toast. Falls back to the older way where the clipboard API is not allowed. */
export async function copy(text: string, what = "Link") {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) return toast(`Could not copy the ${what.toLowerCase()}`, { kind: "error", detail: text });
  }
  toast(`${what} copied`);
}

/** The full URL of an Atrium page, for copying or for another tab. */
export const atriumUrl = (path: string) =>
  new URL(`${import.meta.env.BASE_URL}${path.slice(1)}`, window.location.origin).href;

/** What the shell lets a menu do beyond navigating. App provides it. */
export interface ShellActions {
  /** The framed system open now, if another may be shown beside it. */
  current?: ShellSystem;
  openBeside: (system: ShellSystem, pagePath: string) => void;
  isAdmin: boolean;
}
export const ShellContext = createContext<ShellActions>({ openBeside: () => {}, isAdmin: false });
export const useShell = () => useContext(ShellContext);

const appPathOf = (s: ShellSystem, pagePath: string) => `/apps/${s.id}${pagePath === "/" ? "" : pagePath}`;

/** The menu for a system's page (its first page when `pagePath` is left out). */
export function systemMenu(
  shell: ShellActions,
  s: ShellSystem,
  pagePath = s.pages[0]?.path ?? "/",
): MenuItem[] {
  const page = s.pages.find((p) => p.path === pagePath) ?? s.pages[0];
  const framed = s.embed !== "link";
  const items: MenuItem[] = [];
  if (page && framed) {
    const here = appPathOf(s, page.path);
    items.push({ label: "Open", icon: "open", run: () => navigate(here) });
    // Not on a phone: two systems side by side do not fit.
    const roomForTwo = !window.matchMedia("(max-width: 760px)").matches;
    if (roomForTwo && shell.current && shell.current.id !== s.id && shell.current.embed === "iframe")
      items.push({
        label: `Open beside ${shell.current.name}`,
        icon: "split",
        run: () => shell.openBeside(s, page.path),
      });
    items.push(
      {
        label: "Open in a new Atrium tab",
        icon: "external",
        run: () => void window.open(atriumUrl(here), "_blank"),
      },
      { label: "Copy link", icon: "copy", run: () => copy(atriumUrl(here)) },
      "-",
    );
  }
  if (page)
    items.push(
      {
        label: `Open ${s.name} on its own`,
        icon: "external",
        run: () => void window.open(page.url, "_blank", "noopener"),
      },
      { label: `Copy ${s.name}'s own link`, icon: "copy", run: () => copy(page.url) },
    );
  if (shell.isAdmin)
    items.push("-", {
      label: "Manage system",
      icon: "systems",
      run: () => navigate(`/admin/systems/${s.id}`),
    });
  return items;
}

/** Rendered once by App: the open menu, and a short message after an action. */
export function ContextMenuHost() {
  const [open, setOpen] = useState<Open | null>(null);
  const [pos, setPos] = useState({ left: -9999, top: 0 });
  const box = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Element | null>(null);

  // A long press opens the same menus on touch screens. Android sends "contextmenu" for it already; iPhones and iPads
  // do not, so after a still press Atrium sends one itself, where the finger is.
  useEffect(() => {
    let timer: number | undefined;
    let start: { x: number; y: number; target: EventTarget | null } | null = null;
    let suppressClickUntil = 0;
    const cancel = () => {
      window.clearTimeout(timer);
      start = null;
    };
    const down = (e: TouchEvent) => {
      cancel();
      if (e.touches.length !== 1) return;
      const t = e.touches[0]!;
      start = { x: t.clientX, y: t.clientY, target: e.target };
      timer = window.setTimeout(() => {
        if (!start?.target) return;
        suppressClickUntil = Date.now() + 800;
        start.target.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: start.x,
            clientY: start.y,
          }),
        );
        start = null;
      }, 550);
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (start && t && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) cancel();
    };
    // The browser's own long-press menu came first (Android): leave it at that.
    const native = (e: Event) => e.isTrusted && cancel();
    const click = (e: Event) => {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", cancel);
    window.addEventListener("touchcancel", cancel);
    window.addEventListener("contextmenu", native, true);
    window.addEventListener("click", click, true);
    return () => {
      cancel();
      window.removeEventListener("touchstart", down);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", cancel);
      window.removeEventListener("touchcancel", cancel);
      window.removeEventListener("contextmenu", native, true);
      window.removeEventListener("click", click, true);
    };
  }, []);

  useEffect(() => {
    show = (o) => {
      returnTo.current = document.activeElement;
      setPos({ left: -9999, top: 0 });
      setOpen(o);
    };
  }, []);

  useLayoutEffect(() => {
    if (!open || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const left = Math.max(6, Math.min(open.x, window.innerWidth - r.width - 6));
    // Flip above the pointer when there is no room below.
    const top = open.y + r.height > window.innerHeight - 6 ? Math.max(6, open.y - r.height) : open.y;
    setPos({ left, top });
    box.current.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(null);
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("blur", close); // e.g. a click into a framed system
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", close);
    };
  }, [open]);

  const close = (refocus = true) => {
    setOpen(null);
    if (refocus && returnTo.current instanceof HTMLElement) returnTo.current.focus();
  };
  const choose = async (item: Exclude<MenuItem, "-">) => {
    close(false);
    const done = await item.run();
    if (typeof done === "string") toast(done);
  };
  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => items[(n + items.length) % items.length]?.focus();
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape" || e.key === "Tab") close();
    else return;
    e.preventDefault();
  };

  return (
    <>
      {open && (
        <div
          ref={box}
          className="context-menu"
          role="menu"
          aria-label={open.title ?? "Actions"}
          style={pos}
          onKeyDown={onKey}
          onContextMenu={(e) => e.preventDefault()}
        >
          {open.title && <div className="context-title">{open.title}</div>}
          {open.items.map((item, i) =>
            item === "-" ? (
              <div key={i} className="context-sep" role="separator" />
            ) : (
              <button
                key={i}
                role="menuitem"
                tabIndex={-1}
                className={item.danger ? "danger" : undefined}
                onClick={() => void choose(item)}
              >
                {item.icon ? <Icon name={item.icon} /> : <span className="context-noicon" />}
                {item.label}
              </button>
            ),
          )}
          {!open.button && <div className="context-hint">Shift + right-click: the browser's menu</div>}
        </div>
      )}
    </>
  );
}
