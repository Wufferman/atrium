/**
 * A minimal MCP server (Streamable HTTP, JSON responses, no sessions) for systems that want to offer tools to AI
 * clients through Atrium. Atrium's MCP gateway calls it with a token on behalf of a person; check that token with
 * `verifyAtriumToken(settings, token, { systemId, scope: "mcp" })` before handing the request here.
 *
 *   const mcp = mcpServer({ name: "hello", version: "1.0.0", tools: [greet] });
 *   const r = await mcp.handle(await readJson(req), { person });
 *   res.writeHead(r.status, r.headers).end(r.body);
 */

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

export interface McpTool<C> {
  /** Letters, digits, "_" and "-"; Atrium shows it as `<system id>__<name>`. */
  name: string;
  title?: string;
  description: string;
  /** A JSON Schema object for the arguments. */
  inputSchema: { type: "object"; properties?: Record<string, unknown>; required?: string[] };
  /** MCP tool annotations; Atrium shows them to AI clients, which may ask before a tool that is not read-only. */
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  /** Return text, or a full MCP tool result. Throw to report an error to the AI client. */
  call(args: Record<string, unknown>, context: C): Promise<string | McpToolResult> | string | McpToolResult;
}

export interface McpToolResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

type Rpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

export function mcpServer<C = unknown>(options: {
  name: string;
  version: string;
  instructions?: string;
  tools: McpTool<C>[] | ((context: C) => McpTool<C>[]);
}) {
  const json = (status: number, body: unknown): McpResponse => ({
    status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const error = (id: Rpc["id"], code: number, message: string) =>
    json(200, { jsonrpc: "2.0", id: id ?? null, error: { code, message } });

  return {
    async handle(message: unknown, context: C): Promise<McpResponse> {
      const m = message as Rpc;
      if (!m || typeof m !== "object" || Array.isArray(m) || typeof m.method !== "string") {
        return json(400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Expected one JSON-RPC request." },
        });
      }
      // Notifications (no id) need no answer.
      if (m.id === undefined) return { status: 202, headers: {}, body: "" };
      const tools = typeof options.tools === "function" ? options.tools(context) : options.tools;
      const ok = (result: unknown) => json(200, { jsonrpc: "2.0", id: m.id, result });
      switch (m.method) {
        case "initialize": {
          const asked = String(m.params?.protocolVersion ?? "");
          return ok({
            protocolVersion: (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked)
              ? asked
              : MCP_PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: options.name, version: options.version },
            ...(options.instructions ? { instructions: options.instructions } : {}),
          });
        }
        case "ping":
          return ok({});
        case "tools/list":
          return ok({
            tools: tools.map(({ name, title, description, inputSchema, annotations }) => ({
              name,
              title,
              description,
              inputSchema,
              ...(annotations ? { annotations } : {}),
            })),
          });
        case "tools/call": {
          const tool = tools.find((t) => t.name === m.params?.name);
          if (!tool) return error(m.id, -32602, `Unknown tool: ${String(m.params?.name)}`);
          try {
            const out = await tool.call((m.params?.arguments as Record<string, unknown>) ?? {}, context);
            return ok(typeof out === "string" ? { content: [{ type: "text", text: out }] } : out);
          } catch (err) {
            return ok({ content: [{ type: "text", text: (err as Error).message }], isError: true });
          }
        }
        default:
          return error(m.id, -32601, `Method not found: ${m.method}`);
      }
    },
  };
}
