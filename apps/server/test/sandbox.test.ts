import { describe, expect, it } from "vitest";
import { runCode } from "../src/sandbox.js";

describe("code steps", () => {
  it("reads input, returns a value and collects logs", async () => {
    const r = await runCode(`console.log("hi", input.n); return { doubled: input.n * 2 };`, { n: 21 });
    expect(r).toEqual({ result: { doubled: 42 }, logs: ["hi 21"] });
    expect((await runCode(`return await Promise.resolve(input.a.length)`, { a: [1, 2] })).result).toBe(2);
  });

  it("runs outside Node: nothing from Node can be reached, even through escapes", async () => {
    const r = await runCode(
      `return [typeof require, typeof process, typeof fetch, typeof setTimeout, typeof Buffer, typeof WebAssembly,
               typeof __input, typeof std, typeof os, typeof import.meta];`,
      {},
    ).catch((e: Error) => ({ result: e.message }));
    // import.meta is a syntax error outside modules; check the rest without it.
    const r2 = await runCode(
      `return [typeof require, typeof process, typeof fetch, typeof setTimeout, typeof Buffer, typeof WebAssembly,
               typeof __input, typeof std, typeof os];`,
      {},
    );
    expect(r2.result).toEqual(Array(9).fill("undefined"));
    expect(r).toBeDefined();
    // The usual escapes from node:vm find only QuickJS's own world.
    const escapes = await runCode(
      `const viaCtor = input.constructor.constructor("return typeof process")();
       const viaEval = eval("typeof require");
       const viaFn = Function("return this")();
       let viaImport = "none";
       try { await import("node:fs"); viaImport = "loaded"; } catch (e) { viaImport = "refused"; }
       return { viaCtor, viaEval, globals: Object.getOwnPropertyNames(viaFn).filter((k) => /process|require|module/.test(k)), viaImport };`,
      {},
    );
    expect(escapes.result).toEqual({
      viaCtor: "undefined",
      viaEval: "undefined",
      globals: [],
      viaImport: "refused",
    });
  });

  it("cannot change Atrium's own objects", async () => {
    await runCode(
      `Object.prototype.polluted = 1; Array.prototype.push = null; JSON.parse = null; return 1;`,
      {},
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(JSON.parse("1")).toBe(1);
  });

  it("stops endless loops, waiting forever, memory bombs and deep recursion", async () => {
    await expect(runCode(`while (true) {}`, {}, 300)).rejects.toThrow(/longer/);
    await expect(runCode(`for (;;) { await null; }`, {}, 300)).rejects.toThrow(/longer/);
    await expect(runCode(`await new Promise(() => {});`, {}, 300)).rejects.toThrow(/never happens/);
    await expect(runCode(`const a = []; for (;;) a.push("x".repeat(1e5));`, {})).rejects.toThrow(/128 MB/);
    await expect(runCode(`const f = () => f(); f();`, {})).rejects.toThrow(/recursed/);
    await expect(runCode(`throw new Error("nope")`, {})).rejects.toThrow("Error: nope");
  });
});
