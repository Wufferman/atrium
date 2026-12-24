import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api.js";
import { HoverCard } from "./hover.js";
import { Icon, type IconName } from "./icons.js";
import { contextMenu } from "./contextmenu.js";
import { MdiField, MdiIcon, isMdi } from "./mdi.js";
import { Link } from "./router.js";
import { toast } from "./toast.js";
import type { ShellSystem } from "./types.js";
import { SystemIcon } from "./ui.js";

// ------------------------------------------------------------------------------------------------------- model
/** How a person arranges their sidebar. Kept by Atrium per person (GET/PUT /api/me/sidebar). */
export type SidebarItem =
  | { type: "system"; id: string }
  | {
      type: "folder";
      id: string;
      name: string;
      open: boolean;
      /** One of FOLDER_ICONS, and a colour (#rrggbb), to tell folders apart; also when the sidebar is collapsed. */
      icon?: string;
      color?: string;
      items: SidebarItem[];
    };
export interface SidebarLayout {
  items: SidebarItem[];
  hidden: string[];
}
type Folder = Extract<SidebarItem, { type: "folder" }>;

/** What the sidebar shows: the layout's systems that the person can use, then any not placed yet. */
export type SidebarNode =
  { type: "system"; system: ShellSystem } | { type: "folder"; folder: Folder; items: SidebarNode[] };

export const FOLDER_ICONS: IconName[] = [
  "folder",
  "shield",
  "lock",
  "chart",
  "code",
  "server",
  "cloud",
  "globe",
  "book",
  "briefcase",
  "wrench",
  "people",
  "star",
  "heart",
];
export const FOLDER_COLORS = [
  "#4c6ef5",
  "#12b886",
  "#fab005",
  "#fd7e14",
  "#e03131",
  "#be4bdb",
  "#15aabf",
  "#868e96",
];

/** A folder's own icon in its own colour (the plain folder icon until one is picked). */
export function FolderIcon({ folder }: { folder: { icon?: string; color?: string } }) {
  const name = FOLDER_ICONS.includes(folder.icon as IconName) ? (folder.icon as IconName) : "folder";
  return (
    <span className="folder-icon" style={folder.color ? { color: folder.color } : undefined}>
      {isMdi(folder.icon) ? (
        <MdiIcon icon={folder.icon} fallback={<Icon name="folder" />} />
      ) : (
        <Icon name={name} />
      )}
    </span>
  );
}

const keyOf = (i: SidebarItem) => `${i.type}:${i.id}`;
const MAX_DEPTH = 4;

/** Systems with pages, placed as the layout says. A system in no folder and not hidden goes at the end. */
export function resolve(layout: SidebarLayout, systems: ShellSystem[]): SidebarNode[] {
  const byId = new Map(systems.filter((s) => s.pages.length).map((s) => [s.id, s]));
  const placed = new Set<string>();
  const walk = (items: SidebarItem[]): SidebarNode[] =>
    items.flatMap((i): SidebarNode[] => {
      if (i.type === "folder") return [{ type: "folder", folder: i, items: walk(i.items) }];
      const s = byId.get(i.id);
      if (!s || placed.has(s.id) || layout.hidden.includes(s.id)) return [];
      placed.add(s.id);
      return [{ type: "system", system: s }];
    });
  const nodes = walk(layout.items);
  for (const s of byId.values())
    if (!placed.has(s.id) && !layout.hidden.includes(s.id)) nodes.push({ type: "system", system: s });
  return nodes;
}

/** The layout with every shown system written in, so moving one never moves another by accident. */
function materialize(layout: SidebarLayout, systems: ShellSystem[]): SidebarLayout {
  const listed = new Set<string>();
  const walk = (items: SidebarItem[]) =>
    items.forEach((i) => (i.type === "system" ? listed.add(i.id) : walk(i.items)));
  walk(layout.items);
  const extra = systems
    .filter((s) => s.pages.length && !listed.has(s.id) && !layout.hidden.includes(s.id))
    .map((s): SidebarItem => ({ type: "system", id: s.id }));
  return { items: [...structuredClone(layout.items), ...extra], hidden: [...layout.hidden] };
}

/** Takes the item out of the tree and returns it. */
function take(items: SidebarItem[], key: string): SidebarItem | undefined {
  const i = items.findIndex((x) => keyOf(x) === key);
  if (i >= 0) return items.splice(i, 1)[0];
  for (const x of items)
    if (x.type === "folder") {
      const found = take(x.items, key);
      if (found) return found;
    }
  return undefined;
}
/** The list holding `key`, and its index there. */
function locate(items: SidebarItem[], key: string): [SidebarItem[], number] | undefined {
  const i = items.findIndex((x) => keyOf(x) === key);
  if (i >= 0) return [items, i];
  for (const x of items)
    if (x.type === "folder") {
      const found = locate(x.items, key);
      if (found) return found;
    }
  return undefined;
}
const depthOf = (i: SidebarItem): number =>
  i.type === "folder" ? 1 + Math.max(0, ...i.items.map(depthOf)) : 0;
const contains = (i: SidebarItem, key: string): boolean =>
  i.type === "folder" && i.items.some((x) => keyOf(x) === key || contains(x, key));
/** How many folders hold `key` (0 at the top). */
function levelOf(items: SidebarItem[], key: string, level = 0): number {
  for (const x of items) {
    if (keyOf(x) === key) return level;
    if (x.type === "folder") {
      const l = levelOf(x.items, key, level + 1);
      if (l >= 0) return l;
    }
  }
  return -1;
}

export type Place = "before" | "after" | "into";

/** Moves an item before or after another, or to the end of a folder. Returns why not, if it cannot. */
export function move(
  layout: SidebarLayout,
  key: string,
  place: Place,
  target: string | null,
): string | undefined {
  if (key === target) return;
  const items = layout.items;
  const loc = locate(items, key);
  if (!loc) return;
  const item = loc[0][loc[1]]!;
  if (target && contains(item, target)) return "A folder cannot go inside itself.";
  const level = target === null ? 0 : levelOf(items, target) + (place === "into" ? 1 : 0);
  if (item.type === "folder" && level + depthOf(item) > MAX_DEPTH)
    return `Folders go at most ${MAX_DEPTH} deep.`;
  take(items, key);
  if (target === null) {
    items.push(item);
    return;
  }
  if (place === "into") {
    const to = locate(items, target);
    const folder = to?.[0][to[1]];
    if (folder?.type === "folder") {
      folder.items.push(item);
      folder.open = true;
    }
    return;
  }
  const to = locate(items, target);
  if (!to) items.push(item);
  else to[0].splice(to[1] + (place === "after" ? 1 : 0), 0, item);
}

// ------------------------------------------------------------------------------------------------------ storage
const EMPTY: SidebarLayout = { items: [], hidden: [] };

/** The person's layout, saved to Atrium on every change (the last save wins). */
export function useSidebarLayout(enabled: boolean) {
  const [layout, setLayout] = useState<SidebarLayout>(EMPTY);
  useEffect(() => {
    if (!enabled) return;
    void api.quiet<SidebarLayout>("/api/me/sidebar").then(setLayout, () => {});
  }, [enabled]);
  const saving = useRef(0);
  const save = useCallback((next: SidebarLayout, undo?: SidebarLayout) => {
    setLayout(next);
    const n = ++saving.current;
    api.put<SidebarLayout>("/api/me/sidebar", next).catch((err: Error) => {
      if (n !== saving.current) return;
      toast("Could not save the sidebar", { kind: "error", detail: err.message });
      if (undo) setLayout(undo);
    });
  }, []);
  return { layout, save };
}

// --------------------------------------------------------------------------------------------------- the tree
/** The systems part of the sidebar: folders that open and close, and the systems in them. */
export function SystemTree(props: {
  nodes: SidebarNode[];
  collapsed: boolean;
  activeId: string | undefined;
  renderSystem: (s: ShellSystem) => ReactNode;
  onToggle: (folderId: string) => void;
}) {
  const holds = (n: SidebarNode): boolean =>
    n.type === "system" ? n.system.id === props.activeId : n.items.some(holds);
  // A closed folder opens to show the system open now; closing it again is the person's word, until they go to
  // another page.
  const [shut, setShut] = useState<Set<string>>(() => new Set());
  useEffect(() => setShut(new Set()), [props.activeId]);
  const walk = (nodes: SidebarNode[], depth: number): ReactNode =>
    nodes.map((n) => {
      if (n.type === "system")
        return (
          <div
            key={`s:${n.system.id}`}
            style={{ "--depth": depth } as React.CSSProperties}
            className="tree-item"
          >
            {props.renderSystem(n.system)}
          </div>
        );
      const f = n.folder;
      const active = holds(n);
      const count = countSystems(n.items);
      if (props.collapsed)
        // Icons only: the folder's systems open in a card, so a long list stays one icon.
        return (
          <HoverCard
            key={`f:${f.id}`}
            clickOpens
            card={(close) => (
              <div className="folder-card">
                <div className="peek-title with-icon">
                  <FolderIcon folder={f} /> {f.name}
                </div>
                <FlatList nodes={n.items} depth={0} onPick={close} activeId={props.activeId} />
                {!count && <p className="faint small">Empty</p>}
              </div>
            )}
          >
            <button className={`nav-link nav-folder${active ? " holds-active" : ""}`} aria-label={f.name}>
              <FolderIcon folder={f} />
            </button>
          </HoverCard>
        );
      // A folder holding the page open now shows it, without changing what the person chose.
      const open = f.open || (active && !shut.has(f.id));
      const toggle = () => {
        if (open) {
          setShut((x) => new Set(x).add(f.id));
          if (f.open) props.onToggle(f.id);
        } else {
          setShut((x) => {
            const y = new Set(x);
            y.delete(f.id);
            return y;
          });
          props.onToggle(f.id);
        }
      };
      return (
        <div key={`f:${f.id}`} className="tree-folder" style={{ "--depth": depth } as React.CSSProperties}>
          <button
            className={`nav-link nav-folder${active && !open ? " holds-active" : ""}`}
            aria-expanded={open}
            onClick={toggle}
          >
            <span className={`chev${open ? " down" : ""}`} aria-hidden>
              ›
            </span>
            <FolderIcon folder={f} />
            <span className="nav-label">{f.name}</span>
            {!open && <span className="faint small folder-count">{count}</span>}
          </button>
          {open && <div className="tree-children">{walk(n.items, depth + 1)}</div>}
        </div>
      );
    });
  return <>{walk(props.nodes, 0)}</>;
}

const countSystems = (nodes: SidebarNode[]): number =>
  nodes.reduce((n, x) => n + (x.type === "system" ? 1 : countSystems(x.items)), 0);

function FlatList(props: { nodes: SidebarNode[]; depth: number; onPick: () => void; activeId?: string }) {
  return (
    <>
      {props.nodes.map((n) =>
        n.type === "system" ? (
          n.system.embed === "link" && n.system.pages[0] ? (
            <a
              key={n.system.id}
              className="peek-item"
              href={n.system.pages[0].url}
              target="_blank"
              rel="noreferrer"
              style={{ paddingLeft: 8 + props.depth * 14 }}
              onClick={props.onPick}
            >
              <SystemIcon id={n.system.id} name={n.system.name} /> {n.system.name} ↗
            </a>
          ) : (
            <div key={n.system.id} style={{ paddingLeft: props.depth * 14 }} onClick={props.onPick}>
              <Link
                to={`/apps/${n.system.id}`}
                className={`peek-item${n.system.id === props.activeId ? " active" : ""}`}
              >
                <SystemIcon id={n.system.id} name={n.system.name} /> {n.system.name}
              </Link>
            </div>
          )
        ) : (
          <div key={n.folder.id}>
            <div className="faint small folder-sub" style={{ paddingLeft: 8 + props.depth * 14 }}>
              <FolderIcon folder={n.folder} /> {n.folder.name}
            </div>
            <FlatList
              nodes={n.items}
              depth={props.depth + 1}
              onPick={props.onPick}
              activeId={props.activeId}
            />
          </div>
        ),
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------- arranging
/**
 * Arranging the sidebar: drag systems and folders (or move the focused one with Alt and the arrow keys), make,
 * rename and remove folders, hide and show systems.
 */
export function ArrangeSidebar(props: {
  layout: SidebarLayout;
  systems: ShellSystem[];
  onChange: (next: SidebarLayout) => void;
  onDone: () => void;
}) {
  const work = materialize(props.layout, props.systems);
  const byId = new Map(props.systems.map((s) => [s.id, s]));
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ key: string; place: Place } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const focusKey = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // After a keyboard move, the moved row keeps the focus.
  useEffect(() => {
    if (!focusKey.current) return;
    root.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusKey.current)}"]`)?.focus();
    focusKey.current = null;
  });

  const apply = (change: (l: SidebarLayout) => string | void) => {
    const next = structuredClone(work);
    const problem = change(next);
    if (problem) return toast(problem, { kind: "error" });
    props.onChange(next);
  };
  const doMove = (key: string, place: Place, target: string | null) =>
    apply((l) => move(l, key, place, target));

  const addFolder = () => {
    const id = crypto.randomUUID().slice(0, 8);
    apply((l) => void l.items.unshift({ type: "folder", id, name: "New folder", open: true, items: [] }));
    setRenaming(id);
  };
  const setFolder = (id: string, change: { icon?: string; color?: string }) =>
    apply((l) => {
      const loc = locate(l.items, `folder:${id}`);
      if (!loc) return;
      const f = loc[0][loc[1]] as Folder;
      for (const [k, v] of Object.entries(change) as ["icon" | "color", string | undefined][])
        if (v === undefined) delete f[k];
        else f[k] = v;
    });
  const removeFolder = (id: string) =>
    apply((l) => {
      const loc = locate(l.items, `folder:${id}`);
      if (!loc) return;
      const f = loc[0][loc[1]] as Folder;
      loc[0].splice(loc[1], 1, ...f.items);
    });
  const hide = (id: string) =>
    apply((l) => {
      take(l.items, `system:${id}`);
      l.hidden.push(id);
    });
  const show = (id: string) => apply((l) => void (l.hidden = l.hidden.filter((x) => x !== id)));

  const onKey = (
    e: React.KeyboardEvent,
    item: SidebarItem,
    siblings: SidebarItem[],
    parent: Folder | null,
  ) => {
    if (!e.altKey) return;
    const dir = ({ ArrowUp: "up", ArrowDown: "down", ArrowRight: "in", ArrowLeft: "out" } as const)[
      e.key as "ArrowUp"
    ];
    const step = dir && moves(item, siblings, parent).find((m) => m.dir === dir);
    if (step) {
      e.preventDefault();
      step.run();
      focusKey.current = keyOf(item);
    }
  };
  /** Where an item can move one step: the same moves from Alt + arrow keys, and from the grip's menu (touch). */
  const moves = (item: SidebarItem, siblings: SidebarItem[], parent: Folder | null) => {
    const visible = siblings.filter((x) => x.type === "folder" || byId.get(x.id)?.pages.length);
    const i = visible.findIndex((x) => keyOf(x) === keyOf(item));
    const key = keyOf(item);
    const above = visible[i - 1];
    const list: { dir: "up" | "down" | "in" | "out"; label: string; icon: IconName; run: () => void }[] = [];
    if (above)
      list.push({
        dir: "up",
        label: "Move up",
        icon: "up",
        run: () => doMove(key, "before", keyOf(above)),
      });
    if (i < visible.length - 1)
      list.push({
        dir: "down",
        label: "Move down",
        icon: "down",
        run: () => doMove(key, "after", keyOf(visible[i + 1]!)),
      });
    if (above?.type === "folder")
      list.push({
        dir: "in",
        label: `Into ${above.name}`,
        icon: "folder",
        run: () => doMove(key, "into", keyOf(above)),
      });
    if (parent)
      list.push({
        dir: "out",
        label: `Out of ${parent.name}`,
        icon: "folder",
        run: () => doMove(key, "after", keyOf(parent)),
      });
    return list;
  };
  const gripMenu = (item: SidebarItem, siblings: SidebarItem[], parent: Folder | null, name: string) =>
    contextMenu(
      () => moves(item, siblings, parent).map(({ label, icon, run }) => ({ label, icon, run })),
      `Move ${name}`,
    );

  const dragProps = (key: string, isFolder: boolean) => ({
    draggable: renaming === null,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", key);
      setDrag(key);
    },
    onDragEnd: () => {
      setDrag(null);
      setDrop(null);
    },
    onDragOver: (e: React.DragEvent) => {
      if (!drag || drag === key) return;
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const y = (e.clientY - r.top) / r.height;
      const place: Place = isFolder && y > 0.25 && y < 0.75 ? "into" : y < 0.5 ? "before" : "after";
      if (drop?.key !== key || drop.place !== place) setDrop({ key, place });
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      if (drag && drop) doMove(drag, drop.place, drop.key);
      setDrag(null);
      setDrop(null);
    },
  });
  const dropClass = (key: string) =>
    `${drag === key ? " dragging" : ""}${drop?.key === key ? ` drop-${drop.place}` : ""}`;

  const walk = (items: SidebarItem[], depth: number, parent: Folder | null): ReactNode =>
    items.map((item) => {
      const key = keyOf(item);
      if (item.type === "system") {
        const s = byId.get(item.id);
        if (!s?.pages.length) return null;
        return (
          <div
            key={key}
            data-key={key}
            tabIndex={0}
            className={`arrange-row${dropClass(key)}`}
            style={{ "--depth": depth } as React.CSSProperties}
            aria-label={`${s.name}. Alt and the arrow keys move it.`}
            onKeyDown={(e) => onKey(e, item, items, parent)}
            {...dragProps(key, false)}
          >
            <button
              className="grip"
              tabIndex={-1}
              title="Drag, or tap for a menu"
              aria-hidden
              onClick={(e) => gripMenu(item, items, parent, s.name)(e)}
            >
              <Icon name="grip" />
            </button>
            <SystemIcon id={s.id} name={s.name} />
            <span className="nav-label">{s.name}</span>
            <button
              className="row-btn"
              title={`Hide ${s.name}`}
              aria-label={`Hide ${s.name}`}
              onClick={() => hide(s.id)}
            >
              <Icon name="eye" />
            </button>
          </div>
        );
      }
      return (
        <div key={key} className="arrange-folder">
          <div
            data-key={key}
            tabIndex={0}
            className={`arrange-row folder${dropClass(key)}`}
            style={{ "--depth": depth } as React.CSSProperties}
            aria-label={`Folder ${item.name}. Alt and the arrow keys move it.`}
            onKeyDown={(e) => {
              if (e.key === "F2" || (e.key === "Enter" && e.target === e.currentTarget)) setRenaming(item.id);
              else onKey(e, item, items, parent);
            }}
            {...dragProps(key, true)}
          >
            <button
              className="grip"
              tabIndex={-1}
              title="Drag, or tap for a menu"
              aria-hidden
              onClick={(e) => gripMenu(item, items, parent, item.name)(e)}
            >
              <Icon name="grip" />
            </button>
            <button
              className="row-btn icon-pick"
              title="Icon and colour"
              aria-label={`Icon and colour of ${item.name}`}
              aria-expanded={picking === item.id}
              onClick={() => setPicking((p) => (p === item.id ? null : item.id))}
            >
              <FolderIcon folder={item} />
            </button>
            {renaming === item.id ? (
              <input
                className="rename"
                autoFocus
                defaultValue={item.name}
                maxLength={60}
                aria-label="Folder name"
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") setRenaming(null);
                  e.stopPropagation();
                }}
                onBlur={(e) => {
                  const name = e.currentTarget.value.trim();
                  if (renaming === item.id && name && name !== item.name)
                    apply((l) => {
                      const loc = locate(l.items, key);
                      if (loc) (loc[0][loc[1]] as Folder).name = name;
                    });
                  setRenaming(null);
                  focusKey.current = key;
                }}
              />
            ) : (
              <span className="nav-label" onDoubleClick={() => setRenaming(item.id)}>
                {item.name}
              </span>
            )}
            <button
              className="row-btn"
              title="Rename"
              aria-label={`Rename ${item.name}`}
              onClick={() => setRenaming(item.id)}
            >
              <Icon name="pencil" />
            </button>
            <button
              className="row-btn"
              title="Remove the folder (its systems stay)"
              aria-label={`Remove the folder ${item.name}; its systems stay`}
              onClick={() => removeFolder(item.id)}
            >
              <Icon name="trash" />
            </button>
          </div>
          {picking === item.id && (
            <div
              className="folder-picker"
              style={{ "--depth": depth } as React.CSSProperties}
              onKeyDown={(e) => e.key === "Escape" && setPicking(null)}
            >
              <div className="picker-icons" role="group" aria-label="Icon">
                {FOLDER_ICONS.map((icon) => (
                  <button
                    key={icon}
                    className={(item.icon ?? "folder") === icon ? "on" : ""}
                    aria-pressed={(item.icon ?? "folder") === icon}
                    aria-label={icon}
                    title={icon}
                    style={item.color ? { color: item.color } : undefined}
                    onClick={() => setFolder(item.id, { icon: icon === "folder" ? undefined : icon })}
                  >
                    <Icon name={icon} />
                  </button>
                ))}
              </div>
              <MdiField
                value={isMdi(item.icon) ? item.icon : ""}
                color={item.color}
                onPick={(icon) => setFolder(item.id, { icon })}
              />
              <div className="picker-colors" role="group" aria-label="Colour">
                <button
                  className={`swatch none${!item.color ? " on" : ""}`}
                  aria-pressed={!item.color}
                  aria-label="No colour"
                  title="No colour"
                  onClick={() => setFolder(item.id, { color: undefined })}
                />
                {FOLDER_COLORS.map((c) => (
                  <button
                    key={c}
                    className={`swatch${item.color === c ? " on" : ""}`}
                    aria-pressed={item.color === c}
                    aria-label={c}
                    title={c}
                    style={{ background: c }}
                    onClick={() => setFolder(item.id, { color: c })}
                  />
                ))}
              </div>
            </div>
          )}
          {walk(item.items, depth + 1, item)}
          {!item.items.length && (
            <div
              className="arrange-empty faint small"
              style={{ "--depth": depth + 1 } as React.CSSProperties}
            >
              Drag systems here
            </div>
          )}
        </div>
      );
    });

  const hidden = work.hidden.map((id) => byId.get(id)).filter((s): s is ShellSystem => !!s?.pages.length);
  return (
    <div className="arrange" ref={root}>
      <div className="arrange-tools">
        <button className="side-btn" onClick={addFolder}>
          <Icon name="plus" /> Folder
        </button>
        <button className="side-btn primary" onClick={props.onDone}>
          Done
        </button>
      </div>
      <p className="arrange-hint">
        <span className="for-pointer">
          Drag to reorder or into a folder. Alt + arrow keys move the focused row.
        </span>
        <span className="for-touch">Tap a row's handle to move it up, down or into a folder.</span>
      </p>
      {walk(work.items, 0, null)}
      {/* Dropping below the list puts the item at the top level, last. */}
      <div
        className={`arrange-end${drop?.key === "" ? " drop-after" : ""}`}
        onDragOver={(e) => {
          if (!drag) return;
          e.preventDefault();
          if (drop?.key !== "") setDrop({ key: "", place: "after" });
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (drag) doMove(drag, "after", null);
          setDrag(null);
          setDrop(null);
        }}
      />
      {!!hidden.length && (
        <>
          <div className="nav-section">Hidden</div>
          {hidden.map((s) => (
            <div key={s.id} className="arrange-row hidden-row">
              <SystemIcon id={s.id} name={s.name} />
              <span className="nav-label">{s.name}</span>
              <button
                className="row-btn"
                title={`Show ${s.name}`}
                aria-label={`Show ${s.name}`}
                onClick={() => show(s.id)}
              >
                <Icon name="eyeoff" />
              </button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** Hides one system from the person's sidebar, with Undo. */
export function hideSystem(
  layout: SidebarLayout,
  systems: ShellSystem[],
  id: string,
  save: (l: SidebarLayout, undo?: SidebarLayout) => void,
) {
  const next = materialize(layout, systems);
  take(next.items, `system:${id}`);
  next.hidden.push(id);
  save(next, layout);
  const name = systems.find((s) => s.id === id)?.name ?? id;
  toast(`${name} is hidden from the sidebar`, {
    detail: "Show it again under Arrange.",
    action: { label: "Undo", run: () => save(layout) },
  });
}

/** Opens or closes a folder. */
export function toggleFolder(layout: SidebarLayout, id: string): SidebarLayout {
  const next = structuredClone(layout);
  const loc = locate(next.items, `folder:${id}`);
  if (loc) {
    const f = loc[0][loc[1]] as Folder;
    f.open = !f.open;
  }
  return next;
}
