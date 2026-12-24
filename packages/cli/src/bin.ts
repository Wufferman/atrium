#!/usr/bin/env node
import { parseArgs } from "node:util";
import { checkSystem } from "./check.js";
import { formatReport } from "./report.js";

const VERSION = "0.2.0";

const HELP = `atrium ${VERSION}: tools for systems that integrate with Atrium

Usage:
  atrium check <system URL> [options]   Check a running system against the Atrium contract

Options for check:
  --atrium-origin <url>   The Atrium origin pages must allow in frame-ancestors
  --token <token>         Bearer token for calling capabilities (checks their responses)
                          Also read from ATRIUM_CHECK_TOKEN
  --allow-http            Allow a plain http system that is not on localhost
  --timeout <ms>          Timeout per request (default 10000)
  --json                  Print the report as JSON
  -h, --help              Show this help
  -v, --version           Show the version

Exit codes: 0 no failures, 1 failures, 2 usage error.
`;

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "atrium-origin": { type: "string" },
        token: { type: "string" },
        "allow-http": { type: "boolean" },
        timeout: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n\n${HELP}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const [command, target] = positionals;
  if (values.help || !command) {
    process.stdout.write(HELP);
    return values.help ? 0 : 2;
  }
  if (command !== "check" || !target || positionals.length > 2) {
    process.stderr.write(`Unknown command or missing URL.\n\n${HELP}`);
    return 2;
  }
  try {
    new URL(target);
    if (values["atrium-origin"]) new URL(values["atrium-origin"]);
  } catch {
    process.stderr.write(`Not a URL: ${target}\n`);
    return 2;
  }
  const timeoutMs = values.timeout ? Number(values.timeout) : undefined;
  if (timeoutMs !== undefined && !(timeoutMs > 0)) {
    process.stderr.write("--timeout must be a positive number of milliseconds\n");
    return 2;
  }
  const report = await checkSystem(target, {
    atriumOrigin: values["atrium-origin"],
    token: values.token ?? process.env.ATRIUM_CHECK_TOKEN,
    allowHttp: values["allow-http"],
    timeoutMs,
  });
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  process.stdout.write(`${values.json ? JSON.stringify(report, null, 2) : formatReport(report, color)}\n`);
  return report.ok ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
