import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Pointers that can hover (a mouse or trackpad). On touch screens a hover card would hide what a tap does. */
const canHover = () => window.matchMedia?.("(hover: hover) and (pointer: fine)").matches ?? false;

/**
 * Shows `card` next to `children` while the pointer rests on them, or while they hold keyboard focus. The card stays
 * open while the pointer moves into it, so links in it can be clicked; Escape closes it. It is fixed-positioned, so a
 * scrolling container such as the sidebar does not clip it. `card` renders only when open, so it may load data.
 */
export function HoverCard({
  children,
  card,
  placement = "right",
  delay = 180,
  className,
  variant = "card",
  disabled = false,
  clickOpens = false,
}: {
  children: ReactNode;
  card: (close: () => void) => ReactNode;
  placement?: "right" | "below";
  /** Milliseconds before opening, so passing over does not flash cards. */
  delay?: number;
  className?: string;
  /** "tip": a small label (the collapsed sidebar), "card": a panel. */
  variant?: "card" | "tip";
  /** Show only the children. */
  disabled?: boolean;
  /**
   * A click (or tap) on the anchor opens the card and keeps it open until a click elsewhere, a second click or
   * Escape; for anchors that do nothing else, such as a folder in the collapsed sidebar.
   */
  clickOpens?: boolean;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(undefined);
  const [open, setOpen] = useState(false);
  /** Opened by a click: leaving with the pointer does not close it. */
  const pinned = useRef(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: 0 });

  const later = (fn: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(fn, ms);
  };
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    pinned.current = false;
    setOpen(false);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Place the card beside (or below) its anchor, kept inside the window.
  useLayoutEffect(() => {
    if (!open || !anchor.current || !panel.current) return;
    const a = anchor.current.getBoundingClientRect();
    const p = panel.current.getBoundingClientRect();
    const margin = 8;
    let left = placement === "right" ? a.right + margin : a.left;
    let top = placement === "right" ? a.top - 6 : a.bottom + 6;
    left = Math.max(margin, Math.min(left, window.innerWidth - p.width - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - p.height - margin));
    setPos({ left, top });
  }, [open, placement]);

  // Close when the page scrolls or the window resizes: the anchor has moved. And on a tap or click elsewhere.
  useEffect(() => {
    if (!open) return;
    const off = () => setOpen(false);
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!anchor.current?.contains(t) && !panel.current?.contains(t)) close();
    };
    window.addEventListener("pointerdown", outside, true);
    // Scrolling inside the card itself is fine.
    const scrolled = (e: Event) => {
      if (!panel.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("resize", off);
    window.addEventListener("scroll", scrolled, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", off);
      window.removeEventListener("scroll", scrolled, true);
    };
  }, [open]);

  if (disabled) return <>{children}</>;
  return (
    <div
      ref={anchor}
      className={`hover-anchor${className ? ` ${className}` : ""}`}
      onMouseEnter={() => canHover() && later(() => setOpen(true), delay)}
      onMouseLeave={() => !pinned.current && later(() => setOpen(false), 160)}
      onFocus={(e) => {
        // Keyboard focus (not a click) opens it too.
        if (e.target.matches(":focus-visible")) later(() => setOpen(true), 0);
      }}
      onBlur={(e) => {
        if (!anchor.current?.contains(e.relatedTarget as Node | null)) later(() => setOpen(false), 0);
      }}
      // A right-click menu takes over from the card.
      onContextMenuCapture={close}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          close();
        }
      }}
      onClick={(e) => {
        const inCard = panel.current?.contains(e.target as Node);
        if (clickOpens && !inCard) {
          window.clearTimeout(timer.current);
          // The first click keeps open what hovering showed (or opens it); the next one closes it.
          if (open && pinned.current) close();
          else {
            pinned.current = true;
            setOpen(true);
          }
          return;
        }
        // Following a link inside closes the card.
        if ((e.target as HTMLElement).closest("a, button")) close();
      }}
    >
      {children}
      {open && (
        <div
          ref={panel}
          className={`hover-card ${variant}`}
          style={{ left: pos.left, top: pos.top }}
          role={variant === "tip" ? "tooltip" : "dialog"}
          onMouseEnter={() => window.clearTimeout(timer.current)}
        >
          {card(close)}
        </div>
      )}
    </div>
  );
}
