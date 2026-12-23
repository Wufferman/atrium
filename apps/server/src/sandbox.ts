/**
 * Runs an automation's code step: JavaScript that reads `input` and returns a value for the next steps.
 *
 * It runs in a worker thread, in a fresh V8 context that holds nothing from Node: no require, process, fetch, timers
 * or file system. Only strings cross in and out, so no object from outside can lead back into Node. A step that runs
 * longer than its time limit, or uses more than 64 MB, is stopped. `console.log` is collected for the run's log.
 *
 * This keeps mistakes contained, but node:vm is not a boundary against a determined attacker: only administrators,
 * who already control Atrium, may write code steps.
 */
import { Worker } from "node:worker_threads";

const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const vm = require("node:vm");
const context = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
context.__input = workerData.input;
const source = \`
  "use strict";
  const __logs = [];
  const console = { log: (...a) => __logs.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ")) };
  console.info = console.warn = console.error = console.log;
  (async () => {
    const input = JSON.parse(__input);
    const result = await (async (input) => {\n\${workerData.code}\n})(input);
    return JSON.stringify({ result: result === undefined ? null : result, logs: __logs });
  })();
\`;
(async () => {
  try {
    const out = await new vm.Script(source, { filename: "code-step.js" }).runInContext(context, { timeout: workerData.timeoutMs });
    parentPort.postMessage({ ok: true, out: String(out) });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: String(err && err.message ? err.message : err) });
  }
})();
`;

export interface CodeResult {
  result: unknown;
  logs: string[];
}

export function runCode(code: string, input: unknown, timeoutMs = 2000): Promise<CodeResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, {
      eval: true,
      workerData: { code, input: JSON.stringify(input), timeoutMs },
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
      env: {},
    });
    // Covers waiting on promises, which vm's own timeout does not.
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error(`the code ran longer than ${timeoutMs / 1000} s and was stopped`));
    }, timeoutMs + 200);
    worker.once("message", (m: { ok: boolean; out?: string; error?: string }) => {
      clearTimeout(timer);
      void worker.terminate();
      if (!m.ok) return reject(new Error(m.error));
      if (m.out!.length > 1_000_000) return reject(new Error("the code returned more than 1 MB"));
      resolve(JSON.parse(m.out!) as CodeResult);
    });
    worker.once("error", (err) => {
      clearTimeout(timer);
      reject(
        new Error(
          /memory/i.test(err.message) ? "the code used more than 64 MB and was stopped" : err.message,
        ),
      );
    });
  });
}
