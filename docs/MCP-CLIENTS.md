# Connecting AI clients to Atrium

Atrium's MCP gateway (`<ATRIUM>/mcp`) gives an AI client the tools of every system a person uses, acting as that
person. Each person creates their own token in Atrium under **Account → AI clients (MCP)**.

| Client                                       | How                                                                                            | Works today |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------- |
| Claude Desktop                               | Download the extension (`.mcpb`) from the Account page, open it, paste the token               | Yes         |
| Claude Code                                  | `claude mcp add --transport http atrium <ATRIUM>/mcp --header "Authorization: Bearer <token>"` | Yes         |
| Other clients that send headers              | URL `<ATRIUM>/mcp`, Streamable HTTP, `Authorization: Bearer <token>`                           | Yes         |
| stdio-only clients                           | Run `server/index.js` from the extension with `ATRIUM_MCP_URL` and `ATRIUM_TOKEN` set          | Yes         |
| ChatGPT, Claude custom connectors on the web | Add by URL with OAuth sign-in                                                                  | After M10   |

## Claude Desktop extension

The extension is an [MCP Bundle](https://github.com/modelcontextprotocol/mcpb). It holds:

- `manifest.json`, which names this Atrium (its white-label name) and sets `ATRIUM_MCP_URL` to its address. The token
  is a `sensitive` setting: Claude Desktop asks for it when installing and keeps it in the operating system's
  keychain. It is never in the file, so the file can be shared within the organisation.
- `server/index.js`, a bridge with no dependencies, run by the Node that ships with Claude Desktop. It passes MCP
  messages between stdio and the gateway and understands both JSON and SSE answers.

The bundle passes `mcpb validate`. It is not signed, so Claude Desktop says so when installing.

## ChatGPT and web connectors

ChatGPT's connectors (in developer mode), and Claude's custom connectors on the web, add a remote MCP server by its
URL and sign in with OAuth. They have no field for a bearer token. Atrium already publishes
`/.well-known/oauth-protected-resource`, but the OAuth flow for MCP (authorization server metadata and dynamic client
registration) is part of M10. When that is done, the steps are: in ChatGPT, turn on developer mode for connectors,
create a connector with `<ATRIUM>/mcp`, choose OAuth, and sign in to Atrium. OpenAI changes these menus often; their
help pages have the current place.
