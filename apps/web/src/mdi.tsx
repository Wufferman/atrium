import { useEffect, useState } from "react";
import { Icon } from "./icons.js";

/**
 * Material Design Icons (pictogrammers.com/library/mdi, Apache-2.0), named "mdi:<name>" such as "mdi:rocket-launch".
 * All 7,000+ paths are one large module, so it loads on first use only, as its own file.
 */
type Paths = Record<string, string>;
let loading: Promise<Paths> | undefined;
let loaded: Paths | undefined;
const load = () => (loading ??= import("@mdi/js").then((m) => (loaded = m as unknown as Paths)));

export const isMdi = (icon: string | undefined): icon is string =>
  !!icon && /^mdi:[a-z0-9]+(-[a-z0-9]+)*$/.test(icon);

/** "mdi:rocket-launch" -> "mdiRocketLaunch", the export holding its path. */
const exportName = (icon: string) =>
  "mdi" + icon.slice(4).replace(/(^|-)([a-z0-9])/g, (_m, _d, c: string) => c.toUpperCase());

/** The icon's path, or null if there is no such icon; undefined while the set is loading. */
export function useMdiPath(icon: string | undefined): string | null | undefined {
  const [, rerender] = useState(0);
  useEffect(() => {
    if (isMdi(icon) && !loaded)
      void load().then(
        () => rerender((n) => n + 1),
        () => {},
      );
  }, [icon]);
  if (!isMdi(icon)) return null;
  if (!loaded) return undefined;
  return loaded[exportName(icon)] ?? null;
}

/** An MDI icon at the size of Atrium's own icons. Shows nothing until loaded, and `fallback` for an unknown name. */
export function MdiIcon({ icon, fallback = null }: { icon: string; fallback?: React.ReactNode }) {
  const path = useMdiPath(icon);
  if (path === null) return <>{fallback}</>;
  return (
    <svg className="icon mdi" viewBox="0 0 24 24" width="18" height="18" aria-hidden>
      {path && <path d={path} fill="currentColor" />}
    </svg>
  );
}

/**
 * Any Material Design Icon by name ("rocket-launch" or "mdi:rocket-launch"), with a preview. Names are listed at
 * pictogrammers.com/library/mdi.
 */
export function MdiField(props: {
  value: string;
  color?: string;
  placeholder?: string;
  onPick: (icon: string) => void;
}) {
  const [text, setText] = useState(props.value);
  const name = text.trim().toLowerCase();
  const icon = name ? (name.startsWith("mdi:") ? name : `mdi:${name}`) : "";
  const valid = isMdi(icon);
  const path = useMdiPath(valid ? icon : undefined);
  const problem = !name
    ? null
    : !valid
      ? "Use the name as written in the library, such as rocket-launch."
      : path === null
        ? `There is no MDI icon "${icon.slice(4)}".`
        : null;
  const pick = () => {
    if (valid && path) props.onPick(icon);
  };
  return (
    <div className="mdi-field">
      <div className="mdi-row">
        <span className="mdi-preview" style={props.color ? { color: props.color } : undefined} aria-hidden>
          {valid && path ? <MdiIcon icon={icon} /> : <Icon name="search" />}
        </span>
        <input
          value={text}
          placeholder={props.placeholder ?? "Or an MDI icon: rocket-launch"}
          aria-label="Material Design Icon name"
          aria-invalid={!!problem}
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") pick();
          }}
        />
        <button className="side-btn" disabled={!valid || !path || icon === props.value} onClick={pick}>
          Use
        </button>
      </div>
      {problem ? (
        <div className="mdi-hint bad">{problem}</div>
      ) : (
        <a
          className="mdi-hint"
          href="https://pictogrammers.com/library/mdi/"
          target="_blank"
          rel="noreferrer"
        >
          Browse the icons ↗
        </a>
      )}
    </div>
  );
}
