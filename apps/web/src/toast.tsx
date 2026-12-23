/**
 * Toasts: short messages in a corner that confirm an action, offer to undo it, or tell of something new. They leave
 * on their own, wait while the pointer or focus is on them, and are read out by screen readers.
 */
import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons.js";

export interface ToastOptions {
  kind?: "ok" | "info" | "error";
  /** A second, quieter line. */
  detail?: string;
  /** One button, such as Undo or Open. Choosing it closes the toast. */
  action?: { label: string; run: () => void };
  /** Milliseconds on screen; longer for errors and toasts with a button. */
  duration?: number;
}

interface Item extends ToastOptions {
  id: number;
  text: string;
  leaving?: boolean;
}

let push: (t: Item) => void = () => {};
let next = 1;
const MAX = 4;

export function toast(text: string, options: ToastOptions = {}) {
  push({ id: next++, text, ...options });
}

export function ToastHost() {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    // Two toasts with the same text and none since: show it once.
    push = (t) =>
      setItems((all) => {
        const last = all.at(-1);
        if (last && !last.leaving && last.text === t.text && last.detail === t.detail) return all;
        return [...all, t].slice(-MAX);
      });
  }, []);
  const remove = (id: number) => {
    setItems((all) => all.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    window.setTimeout(() => setItems((all) => all.filter((t) => t.id !== id)), 180);
  };
  return (
    <div className="toasts" aria-live="polite">
      {items.map((t) => (
        <Toast key={t.id} item={t} onClose={() => remove(t.id)} />
      ))}
    </div>
  );
}

const ICON = { ok: "check", info: "bell", error: "alert" } as const;

function Toast({ item, onClose }: { item: Item; onClose: () => void }) {
  const kind = item.kind ?? "ok";
  const duration = item.duration ?? (kind === "error" ? 8000 : item.action ? 6000 : 3500);
  const timer = useRef<number>(undefined);
  const start = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(onClose, duration);
  };
  const stop = () => window.clearTimeout(timer.current);
  useEffect(() => {
    start();
    return stop;
    // Started once; hover and focus pause and restart it.
  }, []);
  return (
    <div
      className={`toast ${kind}${item.leaving ? " leaving" : ""}`}
      role={kind === "error" ? "alert" : "status"}
      onMouseEnter={stop}
      onMouseLeave={start}
      onFocus={stop}
      onBlur={start}
    >
      <span className="toast-icon">
        <Icon name={ICON[kind]} />
      </span>
      <div className="toast-text">
        <div>{item.text}</div>
        {item.detail && <div className="toast-detail">{item.detail}</div>}
      </div>
      {item.action && (
        <button
          className="toast-action"
          onClick={() => {
            item.action!.run();
            onClose();
          }}
        >
          {item.action.label}
        </button>
      )}
      <button className="toast-close" aria-label="Dismiss" onClick={onClose}>
        ×
      </button>
    </div>
  );
}
