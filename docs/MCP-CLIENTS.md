# Connecting AI clients to Atrium

Atrium's MCP gateway (`<ATRIUM>/mcp`) gives an AI client the tools of every system a person uses, acting as that
person. Clients that sign in with OAuth need nothing prepared; for the others, each person creates their own token in
Atrium under **Account → AI clients (MCP)**.

| Client                                       | How                                                                                                                           | Works today |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Claude Desktop                               | Download the extension (`.mcpb`) from the Account page, open it, paste the token                                              | Yes         |
| Claude Code                                  | `claude mcp add --transport http atrium <ATRIUM>/mcp`, then `/mcp` to sign in (or `--header "Authorization: Bearer <token>"`) | Yes         |
| Other clients that send headers              | URL `<ATRIUM>/mcp`, Streamable HTTP, `Authorization: Bearer <token>`                                                          | Yes         |
| stdio-only clients                           | Run `server/index.js` from the extension with `ATRIUM_MCP_URL` and `ATRIUM_TOKEN` set                                         | Yes         |
| ChatGPT, Claude custom connectors on the web | Add `<ATRIUM>/mcp` by URL, sign in to Atrium and allow the app                                                                | Yes         |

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
URL and sign in with OAuth, following the MCP authorization spec:

1. Add a connector with `<ATRIUM>/mcp` (choose OAuth if asked). OpenAI changes these menus often; their help pages
   have the current place.
2. The app finds Atrium's authorization server from `/.well-known/oauth-protected-resource`, registers itself
   (dynamic client registration) and opens Atrium's sign-in.
3. Sign in to Atrium (with a password or your organisation's identity provider), check the app's name and the
   address it returns to, and choose **Allow**.

The app gets 10-minute access tokens for `<ATRIUM>/mcp` only, and refresh tokens for 30 days. It shows under
**Account → AI clients (MCP) → Connected apps**; **Disconnect** stops it at once. An administrator can turn OAuth for
MCP off with `ATRIUM_MCP_OAUTH=false`; tokens keep working then.

Tested with the official MCP TypeScript SDK's OAuth client (discovery, registration, PKCE, resource indicator,
refresh).
