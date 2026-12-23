/**
 * An MCP Bundle (.mcpb) for Claude Desktop: one file to open, after which Claude Desktop asks for the person's Atrium
 * token (kept in the operating system's keychain) and has the tools of every system they use.
 *
 * The bundle holds a manifest and a small bridge with no dependencies, run by the Node that ships with Claude Desktop.
 * The bridge passes MCP messages between Claude Desktop (stdio) and Atrium's gateway (Streamable HTTP). This Atrium's
 * address is in the bundle; the token is not.
 */
import { zip } from "./zip.js";

/** The bridge: newline-delimited JSON-RPC on stdin/stdout ⇄ POST to Atrium, which answers with JSON or SSE. */
export const BRIDGE = `#!/usr/bin/env node
// Atrium MCP bridge: Claude Desktop (stdio) <-> Atrium's MCP gateway (Streamable HTTP). No dependencies.
"use strict";
const URL_ = process.env.ATRIUM_MCP_URL;
const TOKEN = (process.env.ATRIUM_TOKEN || "").trim();
const log = (...a) => process.stderr.write("[atrium] " + a.join(" ") + "\\n");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let session;

if (!URL_) { log("ATRIUM_MCP_URL is not set; reinstall the bundle from Atrium."); process.exit(1); }
if (!TOKEN.startsWith("atr_mcp_")) log("The token should start with atr_mcp_. Create one in Atrium: Account, AI clients (MCP).");

async function forward(message) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: "Bearer " + TOKEN,
  };
  if (session) headers["mcp-session-id"] = session;
  let res;
  try {
    res = await fetch(URL_, { method: "POST", headers, body: JSON.stringify(message) });
  } catch (e) {
    return fail(message, "Atrium could not be reached at " + URL_ + ": " + (e.cause && e.cause.code || e.message));
  }
  const sid = res.headers.get("mcp-session-id");
  if (sid) session = sid;
  if (res.status === 202 || message.id === undefined) return;
  if (res.status === 401) return fail(message, "Atrium refused the token. Create a new one in Atrium (Account, AI clients) and update it in Claude's extension settings.");
  const type = res.headers.get("content-type") || "";
  const text = await res.text();
  if (type.includes("text/event-stream")) {
    for (const block of text.split(/\\r?\\n\\r?\\n/)) {
      const data = block.split(/\\r?\\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\\n");
      if (data) { try { send(JSON.parse(data)); } catch { /* not JSON */ } }
    }
    return;
  }
  try {
    send(JSON.parse(text));
  } catch {
    fail(message, "Atrium answered " + res.status + ": " + text.slice(0, 200));
  }
}

function fail(message, text) {
  log(text);
  if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: text } });
}

let buffer = "";
let queue = Promise.resolve();
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { log("ignored a line that is not JSON"); continue; }
    // Initialize must finish first (it may set a session); later messages may overlap.
    if (message.method === "initialize") queue = queue.then(() => forward(message));
    else queue.then(() => forward(message));
  }
});
process.stdin.on("end", () => queue.then(() => process.exit(0)));
`;

export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "atrium"
  );
}

export function mcpBundle(opts: {
  productName: string;
  mcpUrl: string;
  version: string;
  host: string;
}): Buffer {
  const manifest = {
    manifest_version: "0.3",
    name: slug(opts.productName),
    display_name: opts.productName,
    version: opts.version,
    description: `The tools of every system you use in ${opts.productName}, acting as you.`,
    long_description: `Connects Claude to ${opts.productName} at ${opts.host}. Each system's tools appear with its name in front, and each system lets Claude do only what you may do there. Create a token in ${opts.productName} under Account, AI clients (MCP), and paste it when asked.`,
    author: { name: opts.productName },
    homepage: new URL(opts.mcpUrl).origin,
    server: {
      type: "node",
      entry_point: "server/index.js",
      mcp_config: {
        command: "node",
        args: ["${__dirname}/server/index.js"],
        env: { ATRIUM_MCP_URL: opts.mcpUrl, ATRIUM_TOKEN: "${user_config.token}" },
      },
    },
    tools_generated: true,
    keywords: ["atrium", "mcp", "gateway"],
    compatibility: { platforms: ["darwin", "win32", "linux"], runtimes: { node: ">=18.0.0" } },
    user_config: {
      token: {
        type: "string",
        title: `${opts.productName} token`,
        description: `A personal token from ${opts.productName}: Account, AI clients (MCP), Create token. It starts with atr_mcp_.`,
        sensitive: true,
        required: true,
      },
    },
  };
  return zip([
    { name: "manifest.json", data: JSON.stringify(manifest, null, 2) + "\n" },
    { name: "server/index.js", data: BRIDGE, executable: true },
  ]);
}
