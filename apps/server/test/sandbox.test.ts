import { describe, expect, it } from "vitest";
import { runCode } from "../src/sandbox.js";

describe("code steps", () => {
  it("reads input, returns a value and collects logs", async () => {
    const r = await runCode(`console.log("hi", input.n); return { doubled: input.n * 2 };`, { n: 21 });
    expect(r).toEqual({ result: { doubled: 42 }, logs: ["hi 21"] });
  });

  it("has nothing from Node", async () => {
    const r = await runCode(
      `return [typeof require, typeof process, typeof fetch, typeof setTimeout, typeof globalThis.Buffer];`,
      {},
    );
    expect(r.result).toEqual(["undefined", "undefined", "undefined", "undefined", "undefined"]);
    await expect(runCode(`return eval("1")`, {})).rejects.toThrow(/strings/i);
    await expect(runCode(`return input.constructor.constructor("return process")()`, {})).rejects.toThrow();
  });

  it("stops endless loops and reports errors", async () => {
    await expect(runCode(`while (true) {}`, {}, 300)).rejects.toThrow(/timed out|longer/);
    await expect(runCode(`await new Promise(() => {});`, {}, 300)).rejects.toThrow(/longer/);
    await expect(runCode(`throw new Error("nope")`, {})).rejects.toThrow("nope");
  });
});
