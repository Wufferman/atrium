import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

const base = import.meta.env.BASE_URL.replace(/\/$/, "");

function current() {
  const path = window.location.pathname;
  return (path.startsWith(base) ? path.slice(base.length) : path) || "/";
}

export function navigate(to: string) {
  window.history.pushState(null, "", base + to);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

export function usePath(): string {
  const [path, setPath] = useState(current);
  useEffect(() => {
    const on = () => setPath(current());
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return path;
}

/** Matches "/systems/:id" against a path; returns the params or null. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/");
  const s = path.split("/");
  if (p.length !== s.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i]!.startsWith(":")) params[p[i]!.slice(1)] = decodeURIComponent(s[i]!);
    else if (p[i] !== s[i]) return null;
  }
  return params;
}

export function Link({
  to,
  children,
  className,
  title,
  onContextMenu,
}: {
  to: string;
  children: ReactNode;
  className?: string;
  title?: string;
  onContextMenu?: (e: MouseEvent) => void;
}) {
  const onClick = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={base + to} onClick={onClick} className={className} title={title} onContextMenu={onContextMenu}>
      {children}
    </a>
  );
}
