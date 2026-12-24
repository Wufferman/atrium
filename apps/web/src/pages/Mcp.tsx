import { useState, type FormEvent } from "react";
import { api, isDemo } from "../api.js";
import { copy } from "../contextmenu.js";
import { ErrorBox, SystemIcon, useAction, useLoad, when } from "../ui.js";

interface McpView {
  url: string;
  tokens: { id: string; label: string; createdAt: string; lastUsedAt: string | null }[];
  systems: {
    id: string;
    name: string;
    error?: string;
    tools: { name: string; title?: string; description?: string }[];
  }[];
}

interface AppsView {
  enabled: boolean;
  apps: { id: string; name: string; host: string | null; connectedAt: string | null }[];
}

/** On the account page: personal MCP tokens, how to add Atrium to an AI client, and the tools it will get. */
export function McpSection() {
  const { data, error, reload } = useLoad(() => api.get<McpView>("/api/account/mcp"));
  const apps = useLoad(() => api.get<AppsView>("/api/account/apps"));
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<string>();
  const act = useAction();
  const create = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      setFresh((await api.post<{ token: string }>("/api/account/mcp/tokens", { label })).token);
      setLabel("");
      await reload();
    }, ["Token created", { detail: "Copy it now: it is shown only once." }]);
  };
  const revoke = (id: string, name: string) =>
    window.confirm(`Revoke "${name}"? AI clients using it stop working at once.`) &&
    void act.run(async () => {
      await api.del(`/api/account/mcp/tokens/${id}`);
      await reload();
    }, `Revoked "${name}"`);
  const disconnect = (id: string, name: string) =>
    window.confirm(`Disconnect ${name}? It loses access at once; connect it again from the app to undo.`) &&
    void act.run(async () => {
      await api.del(`/api/account/apps/${id}`);
      await apps.reload();
    }, `Disconnected ${name}`);
  const oauth = apps.data?.enabled ?? false;
  const total = data?.systems.reduce((n, s) => n + s.tools.length, 0) ?? 0;
  const command =
    data &&
    `claude mcp add --transport http atrium ${data.url} --header "Authorization: Bearer ${fresh ?? "<your token>"}"`;

  return (
    <div className="panel">
      <h2>AI clients (MCP)</h2>
      <p className="muted">
        Give an AI client such as Claude one MCP server with the tools of every system you use here. It acts
        as you: each system lets it do only what you may do.
      </p>
      <ErrorBox error={error ?? act.error} />
      {!!apps.data?.apps.length && (
        <>
          <h3>Connected apps</h3>
          <table>
            <thead>
              <tr>
                <th>App</th>
                <th>Returns to</th>
                <th>Connected</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {apps.data.apps.map((a) => (
                <tr key={a.id}>
                  <td>{a.name}</td>
                  <td className="muted">{a.host}</td>
                  <td className="muted">{a.connectedAt ? when(a.connectedAt) : ""}</td>
                  <td>
                    <button className="danger" onClick={() => disconnect(a.id, a.name)} disabled={act.busy}>
                      Disconnect
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <h3>Tokens</h3>
      <p className="faint small">
        For clients that send a token instead of signing in{oauth ? " (apps that sign in need none)" : ""}.
      </p>
      <form className="inline-form" onSubmit={create}>
        <input
          placeholder="What it is for, such as Claude on my laptop"
          aria-label="Token name"
          required
          maxLength={60}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button className="primary" disabled={act.busy}>
          Create token
        </button>
      </form>
      {fresh && (
        <div className="note">
          Your new token is shown once. Copy the command now; it already contains the token.
        </div>
      )}
      {data && <ClientSetup url={data.url} command={command!} hasFresh={!!fresh} oauth={oauth} />}
      {!!data?.tokens.length && (
        <table>
          <thead>
            <tr>
              <th>Token</th>
              <th>Created</th>
              <th>Last used</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.tokens.map((t) => (
              <tr key={t.id}>
                <td>{t.label}</td>
                <td className="muted">{when(t.createdAt)}</td>
                <td className="muted">{t.lastUsedAt ? when(t.lastUsedAt) : "never"}</td>
                <td>
                  <button className="danger" onClick={() => revoke(t.id, t.label)} disabled={act.busy}>
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2 className="access-head">
        Your tools{" "}
        <span className="faint small">
          {total} from {data?.systems.length ?? 0} systems
        </span>
      </h2>
      {data && !data.systems.length && <p className="muted">None of your systems offers MCP tools yet.</p>}
      {data?.systems.map((s) => (
        <div className="access-system" key={s.id}>
          <div className="with-icon">
            <SystemIcon id={s.id} name={s.name} />
            <div className="sys-name">{s.name}</div>
          </div>
          {s.error && (
            <div className="note">
              {s.name} did not answer: {s.error}
            </div>
          )}
          <div className="tool-list">
            {s.tools.map((t) => (
              <div key={t.name}>
                <code>{t.name}</code> <span className="muted">{t.description}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

type Client = "desktop" | "code" | "chatgpt" | "other";

/** How to connect each kind of AI client, stated as it is today. */
function ClientSetup({
  url,
  command,
  hasFresh,
  oauth,
}: {
  url: string;
  command: string;
  hasFresh: boolean;
  oauth: boolean;
}) {
  const [client, setClient] = useState<Client>(oauth ? "chatgpt" : "desktop");
  const tabs: [Client, string][] = [
    ["desktop", "Claude Desktop"],
    ["code", "Claude Code"],
    ["chatgpt", "ChatGPT and web apps"],
    ["other", "Other clients"],
  ];
  return (
    <div className="client-setup">
      <div className="segmented" role="tablist">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={client === id}
            className={client === id ? "on" : ""}
            onClick={() => setClient(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {client === "desktop" && (
        <ol className="setup-steps">
          <li>Create a token above and copy it.</li>
          <li>
            <a
              className="button primary"
              href={isDemo ? undefined : "/api/account/mcp/bundle.mcpb"}
              onClick={
                isDemo
                  ? () =>
                      window.alert(
                        "The demo has no server to build the extension. In a real Atrium, this downloads it.",
                      )
                  : undefined
              }
              download
            >
              Download the extension
            </a>{" "}
            and open the file; Claude Desktop offers to install it.
          </li>
          <li>Paste the token when Claude asks. It is kept in your computer's keychain, not in the file.</li>
        </ol>
      )}
      {client === "code" && (
        <>
          {oauth && (
            <p className="small">
              Run <code>claude mcp add --transport http atrium {url}</code>, then <code>/mcp</code> in Claude
              Code to sign in to Atrium. Or use a token:
            </p>
          )}
          <p className="faint small">
            Run this in a terminal{hasFresh ? "; it already holds your new token" : ""}:
          </p>
          <div className="secret">
            <code>{command}</code>
            <button className="small-button" onClick={() => void copy(command, "Command")}>
              Copy
            </button>
          </div>
        </>
      )}
      {client === "chatgpt" && oauth && (
        <div className="stack tight">
          <p className="small">
            Add <code>{url}</code> as a remote MCP server (in ChatGPT: a connector in developer mode; in
            Claude on the web: a custom connector) and choose OAuth if asked. The app registers itself and
            sends you to {"this Atrium"} to allow it; it then shows under Connected apps.
          </p>
          <div className="secret">
            <code>{url}</code>
            <button className="small-button" onClick={() => void copy(url, "Address")}>
              Copy
            </button>
          </div>
          <p className="faint small">
            Menus in these apps change often; their help pages show the current place.
          </p>
        </div>
      )}
      {client === "chatgpt" && !oauth && (
        <div className="stack tight">
          <p className="small">
            ChatGPT, and Claude's custom connectors on the web, add remote MCP servers by URL and sign in with
            OAuth. They have no field for a token like the one above.
          </p>
          <p className="small">
            This Atrium has OAuth sign-in for MCP turned off (<code>ATRIUM_MCP_OAUTH=false</code>). Use Claude
            Desktop, Claude Code or another client that sends a token.
          </p>
        </div>
      )}
      {client === "other" && (
        <p className="small">
          Server URL <code>{url}</code>, transport Streamable HTTP, header{" "}
          <code>Authorization: Bearer &lt;token&gt;</code>. Clients that only speak stdio can use the bridge
          inside the Claude Desktop extension (<code>server/index.js</code>, no dependencies) with{" "}
          <code>ATRIUM_MCP_URL</code> and <code>ATRIUM_TOKEN</code> set.
        </p>
      )}
    </div>
  );
}
