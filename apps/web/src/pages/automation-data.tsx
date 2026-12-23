/**
 * The data side of the automation editor: values from the last run shown as chips you can drag into any field, a
 * preview of each value on hover, and, under each field, what its placeholders turn into.
 */
import { createContext, useContext, useState, type DragEvent, type ReactNode } from "react";

/** What the last run (or the sample event) knew: the same shape the server fills placeholders from. */
export interface RunContext {
  event: unknown;
  steps: unknown[];
  automation: { name: string };
  now: string;
}
const Ctx = createContext<RunContext | null>(null);
export const RunContextProvider = Ctx.Provider;

const MIME = "application/x-atrium-placeholder";
/** Whether a drag may carry a value: ours, or plain text (which may be a typed or copied {{placeholder}}). */
const mayCarry = (dt: DataTransfer) => dt.types.includes(MIME) || dt.types.includes("text/plain");
/** The dropped placeholder's path, from our own data or from plain text that is exactly one placeholder. */
function droppedPath(dt: DataTransfer): string | undefined {
  return (
    dt.getData(MIME) ||
    dt
      .getData("text/plain")
      .trim()
      .match(/^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/)?.[1] ||
    undefined
  );
}

// The same rules as the server (apps/server/src/automations.ts).
function lookup(context: unknown, path: string): unknown {
  let v = context;
  for (const part of path.split(".")) {
    if (v === null || v === undefined || typeof v !== "object") return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}
const ONE = /^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/;
const ANY = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;
export function fill(template: string, context: unknown): { value: unknown; missing: string[] } {
  const missing: string[] = [];
  const only = template.match(ONE);
  if (only) {
    const v = lookup(context, only[1]!);
    if (v === undefined) missing.push(only[1]!);
    return { value: v, missing };
  }
  const value = template.replace(ANY, (_, path: string) => {
    const v = lookup(context, path);
    if (v === undefined) missing.push(path);
    return v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v);
  });
  return { value, missing };
}

export function preview(v: unknown, max = 600): string {
  if (v === undefined) return "(nothing yet)";
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 2);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
const kind = (v: unknown) =>
  Array.isArray(v)
    ? `list of ${v.length}`
    : v === null
      ? "empty"
      : typeof v === "object"
        ? "object"
        : typeof v;

// --------------------------------------------------------------------------------------------- chips and tree
/** A value you can drag into a field. Hover shows what it holds. */
export function Chip({ path, label, value }: { path: string; label?: string; value?: unknown }) {
  const onDragStart = (e: DragEvent) => {
    e.dataTransfer.setData("text/plain", `{{${path}}}`);
    e.dataTransfer.setData(MIME, path);
    e.dataTransfer.effectAllowed = "copy";
    document.body.classList.add("dragging-data");
  };
  return (
    <span
      className="data-chip"
      draggable
      onDragStart={onDragStart}
      onDragEnd={() => document.body.classList.remove("dragging-data")}
      tabIndex={0}
      aria-label={`${path}: drag into a field`}
    >
      <span className="data-chip-label">{label ?? path}</span>
      {value !== undefined && <span className="data-chip-kind">{kind(value)}</span>}
      <span className="data-pop" role="tooltip">
        <span className="data-pop-path">{`{{${path}}}`}</span>
        <pre>{preview(value)}</pre>
        <span className="faint">Drag into any field below</span>
      </span>
    </span>
  );
}

/** A value's fields as chips, nested a few levels. */
export function ValueTree({ value, path, depth = 0 }: { value: unknown; path: string; depth?: number }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (value === null || typeof value !== "object" || depth > 3) return null;
  const entries = (
    Array.isArray(value) ? value.slice(0, 3).map((v, i) => [String(i), v] as const) : Object.entries(value)
  ).slice(0, 30);
  return (
    <ul className="value-tree">
      {entries.map(([k, v]) => {
        const p = `${path}.${k}`;
        const nested = v !== null && typeof v === "object" && depth < 3;
        return (
          <li key={k}>
            {nested && (
              <button
                type="button"
                className="tree-toggle"
                onClick={() => setOpen({ ...open, [k]: !open[k] })}
                aria-label={open[k] ? "Collapse" : "Expand"}
              >
                {open[k] ? "▾" : "▸"}
              </button>
            )}
            <Chip path={p} label={Array.isArray(value) ? `[${k}]` : k} value={v} />
            {nested && open[k] && <ValueTree value={v} path={p} depth={depth + 1} />}
          </li>
        );
      })}
    </ul>
  );
}

/** A step's or the trigger's data, as a row of chips you can open up. */
export function DataOut({
  title,
  path,
  value,
  empty,
}: {
  title: string;
  path: string;
  value: unknown;
  empty: string;
}) {
  return (
    <div className="data-out">
      <div className="data-out-head">
        <span>{title}</span>
        <Chip path={path} label="all" value={value} />
      </div>
      {value === undefined ? (
        <div className="faint small">{empty}</div>
      ) : (
        <ValueTree value={value} path={path} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ drop targets
function Resolved({ template }: { template: string }) {
  const ctx = useContext(Ctx);
  if (!template.includes("{{")) return null;
  if (!ctx) return <div className="resolved faint">Run it once to preview the placeholders here.</div>;
  const { value, missing } = fill(template, ctx);
  return (
    <div className={`resolved${missing.length ? " warn" : ""}`}>
      <span className="resolved-arrow">→</span>
      <code>{preview(value, 240)}</code>
      {missing.length > 0 && <span className="small"> · not in the last run: {missing.join(", ")}</span>}
    </div>
  );
}

/** Inserts the dropped placeholder where the pointer is (the browser does that for text), or at the end. */
function insertAtDrop(
  e: DragEvent<HTMLInputElement | HTMLTextAreaElement>,
  value: string,
  set: (v: string) => void,
) {
  const path = droppedPath(e.dataTransfer);
  if (!path) return; // ordinary text: let the browser handle it
  e.preventDefault();
  const el = e.currentTarget;
  el.focus();
  const at = el.selectionStart ?? value.length;
  const token = `{{${path}}}`;
  set(value.slice(0, at) + token + value.slice(el.selectionEnd ?? at));
  document.body.classList.remove("dragging-data");
}

export function TInput({
  value,
  onChange,
  ...rest
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  "aria-label"?: string;
}) {
  const [over, setOver] = useState(false);
  return (
    <span className={`drop-field${over ? " over" : ""}`}>
      <input
        {...rest}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onDragOver={(e) => {
          if (mayCarry(e.dataTransfer)) {
            e.preventDefault();
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          insertAtDrop(e, value, onChange);
        }}
      />
      <Resolved template={value} />
    </span>
  );
}

export function TArea({
  value,
  onChange,
  rows = 2,
  ...rest
}: {
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  placeholder?: string;
  "aria-label"?: string;
}) {
  const [over, setOver] = useState(false);
  return (
    <span className={`drop-field${over ? " over" : ""}`}>
      <textarea
        {...rest}
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onDragOver={(e) => {
          if (mayCarry(e.dataTransfer)) {
            e.preventDefault();
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          insertAtDrop(e, value, onChange);
        }}
      />
      <Resolved template={value} />
    </span>
  );
}

/** A container that takes a dropped value as a new named entry (parameters, arguments). */
export function DropZone({
  onDropPath,
  children,
  hint,
}: {
  onDropPath: (path: string) => void;
  children: ReactNode;
  hint: string;
}) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={`drop-zone${over ? " over" : ""}`}
      onDragOver={(e) => {
        if (mayCarry(e.dataTransfer) && !(e.target as HTMLElement).closest("input,textarea")) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
      }}
      onDrop={(e) => {
        const path = droppedPath(e.dataTransfer);
        setOver(false);
        if (!path || (e.target as HTMLElement).closest("input,textarea")) return;
        e.preventDefault();
        document.body.classList.remove("dragging-data");
        onDropPath(path);
      }}
    >
      {children}
      <div className="drop-hint">{hint}</div>
    </div>
  );
}

/** The last part of a path that reads as a name: `event.data.cve` → `cve`, `steps.1.json.0.name` → `name`. */
export function nameFor(path: string): string {
  const parts = path.split(".").filter((p) => !/^\d+$/.test(p) && !["data", "json", "result"].includes(p));
  return parts[parts.length - 1] ?? "value";
}
