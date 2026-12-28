import { afterEach, describe, expect, it } from "vitest";
import { ATRIUM_NAV_PROTOCOL, connectAtriumFrame } from "../src/frame";

/** A window in a frame: a parent that records what it is sent, a history, a location and event listeners. */
function fakeFrame(start = "/app/") {
  const sent: { message: { type: string; path: string }; origin: string }[] = [];
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const parent = { postMessage: (message: never, origin: string) => sent.push({ message, origin }) };
  let url = new URL(start, "https://sys.example.com");
  const location = {
    get pathname() {
      return url.pathname;
    },
    get search() {
      return url.search;
    },
    get hash() {
      return url.hash;
    },
    get href() {
      return url.href;
    },
    replace(to: string) {
      url = new URL(to, url);
      fire("hashchange", {});
    },
  };
  const history = {
    state: null,
    pushState: (_d: unknown, _u: string, to?: string | null) => void (url = new URL(to ?? url.href, url)),
    replaceState: (_d: unknown, _u: string, to?: string | null) => void (url = new URL(to ?? url.href, url)),
  };
  const fire = (type: string, e: unknown) => listeners.get(type)?.forEach((l) => l(e));
  const window = {
    parent,
    location,
    history,
    addEventListener: (t: string, l: (e: unknown) => void) =>
      void (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(l),
    removeEventListener: (t: string, l: (e: unknown) => void) => void listeners.get(t)?.delete(l),
    dispatchEvent: (e: { type: string }) => (fire(e.type, e), true),
    PopStateEvent: class {
      constructor(public type: string) {}
    },
  };
  (globalThis as { window?: unknown }).window = window;
  const fromAtrium = (data: unknown, origin = "https://atrium.example.com", source: unknown = parent) =>
    fire("message", { data, origin, source });
  return { window, sent, fromAtrium, fire };
}

const msg = (type: string, path?: string) => ({ protocol: ATRIUM_NAV_PROTOCOL, type, path });
afterEach(() => void delete (globalThis as { window?: unknown }).window);

describe("connectAtriumFrame", () => {
  it("does nothing outside a frame", () => {
    const w = { parent: null as unknown };
    w.parent = w;
    (globalThis as { window?: unknown }).window = w;
    expect(() => connectAtriumFrame()()).not.toThrow();
  });

  it("answers Atrium's hello, goes where it is asked and reports its own steps, to Atrium only", async () => {
    const f = fakeFrame();
    const routed: string[] = [];
    f.window.addEventListener("popstate", () => routed.push(f.window.location.pathname));
    const stop = connectAtriumFrame();
    // Nothing is said before Atrium has said hello (its origin is unknown till then).
    f.window.history.pushState(null, "", "/app/early");
    await Promise.resolve();
    expect(f.sent).toEqual([]);

    f.fromAtrium(msg("hello"));
    expect(f.sent).toEqual([{ message: msg("ready", "/app/early"), origin: "https://atrium.example.com" }]);

    // Atrium asks: the app's router hears popstate; the step is not echoed back.
    f.fromAtrium(msg("navigate", "/app/incidents?open=1"));
    await Promise.resolve();
    expect(routed).toEqual(["/app/incidents"]);
    expect(f.window.location.href).toBe("https://sys.example.com/app/incidents?open=1");
    expect(f.sent).toHaveLength(1);

    // A hash-only step uses location.replace (hash routers).
    f.fromAtrium(msg("navigate", "/app/incidents?open=1#/l/1"));
    expect(f.window.location.hash).toBe("#/l/1");

    // The app moves by itself: Atrium hears it.
    f.window.history.pushState(null, "", "/app/monitors");
    await Promise.resolve();
    expect(f.sent.at(-1)).toEqual({
      message: msg("location", "/app/monitors"),
      origin: "https://atrium.example.com",
    });

    // Not from the parent, from another origin, or to another host: ignored.
    f.fromAtrium(msg("navigate", "/app/x"), "https://atrium.example.com", {});
    f.fromAtrium(msg("navigate", "/app/x"), "https://evil.example.com");
    f.fromAtrium(msg("navigate", "//evil.example.com/x"));
    f.fromAtrium(msg("navigate", "/\\evil.example.com"));
    f.fromAtrium({ type: "navigate", path: "/app/x" });
    expect(f.window.location.pathname).toBe("/app/monitors");
    stop();
  });

  it("uses the app's own navigate when given", () => {
    const f = fakeFrame();
    const asked: string[] = [];
    connectAtriumFrame({ navigate: (p) => asked.push(p) });
    f.fromAtrium(msg("hello"));
    f.fromAtrium(msg("navigate", "/app/people"));
    expect(asked).toEqual(["/app/people"]);
  });
});
