/**
 * Runs an automation's code step: JavaScript that reads `input` and returns a value for the next steps.
 *
 * Layers, from the inside out:
 *
 * 1. **A different JavaScript engine.** The code runs in QuickJS compiled to WebAssembly, not in Node's engine. It is
 *    given no host functions at all: no require, process, file system, network, timers or anything else from Node.
 *    The input goes in as one JSON string and the result comes out as one JSON string; `console.log` is defined inside
 *    QuickJS. WebAssembly can only touch its own memory, so even a bug in QuickJS stays inside it.
 * 2. **Its own operating-system process**, started for each run with no environment variables (no secrets), Node's
 *    permission model on (it may read only the QuickJS files: no writing files, starting processes, threads or native
 *    add-ons), and a small heap. Nothing of Atrium's memory, database or keys exists in that process.
 * 3. **Limits Atrium enforces from outside:** the process is killed when its time is up or when its memory, as the
 *    operating system counts it, passes 128 MB (QuickJS's own cap misses long strings, so this one does not rely on
 *    it). Output over 1 MB is refused.
 */
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname } from "node:path";

const req = createRequire(import.meta.url);
/**
 * The node_modules folder a package sits in, so the child may read it (and the packages it links to) and nothing else.
 * With pnpm that folder holds just the package and its own dependencies.
 */
function modulesDir(name: string, from = req): string {
  let dir = realpathSync(from.resolve(name));
  while (dir !== dirname(dir) && basename(dir) !== "node_modules") dir = dirname(dir);
  return dir;
}
const MODULES = {
  core: realpathSync(req.resolve("quickjs-emscripten-core")),
  variant: realpathSync(req.resolve("@jitl/quickjs-wasmfile-release-sync")),
};
const READABLE = [
  ...new Set([
    modulesDir("quickjs-emscripten-core"),
    modulesDir("@jitl/quickjs-wasmfile-release-sync"),
    modulesDir("@jitl/quickjs-ffi-types", createRequire(MODULES.core)),
  ]),
];
const PERMISSION_FLAG = process.allowedNodeEnvironmentFlags.has("--permission")
  ? "--permission"
  : "--experimental-permission";
export const MEMORY_LIMIT_MB = 128;

/** The child: reads {code, input, timeoutMs, modules} from stdin, writes one JSON line to stdout. Our code, not the step's. */
const CHILD = `
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => main(JSON.parse(raw)).catch((e) => done({ ok: false, error: describe(e) + (e && e.resource ? " (" + e.resource + ")" : "") })));
function done(m) { process.stdout.write(JSON.stringify(m), () => process.exit(0)); }

const PRELUDE = \`
  "use strict";
  const __logs = [];
  const __text = (x) => typeof x === "string" ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })();
  globalThis.console = { log: (...a) => { if (__logs.length < 200) __logs.push(a.map(__text).join(" ").slice(0, 2000)); } };
  console.info = console.warn = console.error = console.debug = console.log;
\`;

async function main({ code, input, timeoutMs, modules }) {
  const { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } = require(modules.core);
  const variant = require(modules.variant);
  const QuickJS = await newQuickJSWASMModuleFromVariant(variant.default ?? variant);
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(64 * 1024 * 1024);
  runtime.setMaxStackSize(1024 * 1024);
  const vm = runtime.newContext();
  let deadline = Infinity;
  // Past the deadline, whatever QuickJS reports (an interrupted job can surface as another error) is a timeout.
  const fail = (e) => done({ ok: false, error: Date.now() > deadline ? "timeout" : describe(e) });
  vm.unwrapResult(vm.evalCode(PRELUDE, "prelude.js")).dispose();
  const inputHandle = vm.newString(input);
  vm.setProp(vm.global, "__input", inputHandle);
  inputHandle.dispose();
  const source =
    "(async () => { const input = JSON.parse(__input); delete globalThis.__input;" +
    " const result = await (async (input) => {\\n" + code + "\\n})(input);" +
    " return JSON.stringify({ result: result === undefined ? null : result, logs: __logs }); })()";
  deadline = Date.now() + timeoutMs;
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(deadline));
  const evaluated = vm.evalCode(source, "code-step.js");
  if (evaluated.error) return fail(vm.dump(evaluated.error));
  const promise = evaluated.value;
  for (;;) {
    const state = vm.getPromiseState(promise);
    if (state.type === "fulfilled") return done({ ok: true, out: vm.getString(state.value) });
    if (state.type === "rejected") return fail(vm.dump(state.error));
    if (Date.now() > deadline) return done({ ok: false, error: "timeout" });
    const jobs = runtime.executePendingJobs();
    if (jobs.error) return fail(vm.dump(jobs.error));
    if (jobs.value === 0 && vm.getPromiseState(promise).type === "pending") {
      return done({ ok: false, error: "the code waited for something that never happens (there are no timers or network here)" });
    }
  }
}

function describe(e) {
  const message = e && typeof e === "object" ? (e.message ?? JSON.stringify(e)) : String(e);
  if (/interrupted/i.test(message)) return "timeout";
  if (/out of memory|too long/i.test(message)) return "memory";
  if (/stack overflow|call stack/i.test(message)) return "the code recursed too deeply and was stopped";
  return (e && e.name ? e.name + ": " : "") + message;
}
`;

export interface CodeResult {
  result: unknown;
  logs: string[];
}

/** The resident memory of a process in MB, from Linux's /proc; undefined elsewhere (then only the time limit applies). */
function residentMb(pid: number): number | undefined {
  try {
    const m = readFileSync(`/proc/${pid}/status`, "utf8").match(/VmRSS:\s+(\d+) kB/);
    return m ? Number(m[1]) / 1024 : undefined;
  } catch {
    return undefined;
  }
}

export function runCode(code: string, input: unknown, timeoutMs = 2000): Promise<CodeResult> {
  const timedOut = () => new Error(`the code ran longer than ${timeoutMs / 1000} s and was stopped`);
  const tooBig = () => new Error(`the code used more than ${MEMORY_LIMIT_MB} MB and was stopped`);
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        PERMISSION_FLAG,
        ...READABLE.map((d) => `--allow-fs-read=${d}`),
        "--max-old-space-size=48",
        "--disallow-code-generation-from-strings",
        "--no-warnings",
        "-e",
        CHILD,
      ],
      { env: {}, stdio: ["pipe", "pipe", "pipe"], cwd: READABLE[0], windowsHide: true },
    );
    let out = "";
    let err = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      if (child.exitCode === null) child.kill("SIGKILL");
      fn();
    };
    // Startup takes a moment; the code's own clock starts inside the child.
    const timer = setTimeout(() => finish(() => reject(timedOut())), timeoutMs + 2000);
    const watch = setInterval(() => {
      const mb = child.pid ? residentMb(child.pid) : undefined;
      if (mb !== undefined && mb > MEMORY_LIMIT_MB) finish(() => reject(tooBig()));
    }, 20);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (c: string) => {
      out += c;
      if (out.length > 1_100_000) finish(() => reject(new Error("the code returned more than 1 MB")));
    });
    child.stderr.on("data", (c: Buffer) => (err = (err + c.toString()).slice(-2000)));
    child.on("error", (e) =>
      finish(() => reject(new Error(`could not start the code sandbox: ${e.message}`))),
    );
    child.on("close", () =>
      finish(() => {
        let m: { ok: boolean; out?: string; error?: string };
        try {
          m = JSON.parse(out) as typeof m;
        } catch {
          return reject(
            /memory/i.test(err)
              ? tooBig()
              : new Error(
                  `the code sandbox stopped unexpectedly${err ? `: ${err.trim().split("\n").pop()}` : ""}`,
                ),
          );
        }
        if (!m.ok)
          return reject(
            m.error === "timeout" ? timedOut() : m.error === "memory" ? tooBig() : new Error(m.error),
          );
        if (m.out!.length > 1_000_000) return reject(new Error("the code returned more than 1 MB"));
        resolve(JSON.parse(m.out!) as CodeResult);
      }),
    );
    child.stdin.end(
      JSON.stringify({ code, input: JSON.stringify(input ?? null), timeoutMs, modules: MODULES }),
    );
  });
}
