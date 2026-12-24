import { useState, type FormEvent } from "react";
import { api, isDemo } from "../api.js";
import { Link, navigate } from "../router.js";
import type { SystemDetail, SystemView } from "../types.js";
import { ExternalForm } from "./External.js";
import { HoverCard } from "../hover.js";
import { atriumUrl, contextMenu, copy, type MenuItem } from "../contextmenu.js";
import { ApprovalPeek } from "../peeks.js";
import { toast } from "../toast.js";
import { ErrorBox, PageHead, StatusBadge, SystemIcon, useAction, useLoad, when } from "../ui.js";

export function SystemsPage({ onChange }: { onChange: () => void }) {
  const { data, error, reload } = useLoad(() => api.get<{ systems: SystemView[] }>("/api/admin/systems"));
  const [url, setUrl] = useState("");
  const add = useAction();
  const [external, setExternal] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void add.run(async () => {
      const r = await api.post<{ system: SystemDetail }>("/api/admin/systems", { url });
      setUrl("");
      onChange();
      navigate(`/admin/systems/${r.system.id}`);
    });
  };

  const systems = data?.systems ?? [];
  const waiting = systems.filter((s) => s.needsApproval).length;
  return (
    <>
      <PageHead
        title="Systems"
        sub={
          waiting
            ? `${waiting} system${waiting === 1 ? "" : "s"} waiting for your approval.`
            : "Every system Atrium knows about. Each one describes itself in its manifest."
        }
      />
      <div className="panel">
        <h2>Add a system</h2>
        <form className="inline-form" onSubmit={submit}>
          <input
            placeholder={
              isDemo
                ? "Try https://wiki.example.com, https://tickets.example.com, or another company's https://payroll.other-company.example"
                : "https://system.example.com"
            }
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-label="System URL"
            required
          />
          <button className="primary" disabled={add.busy}>
            {add.busy ? "Reading manifest…" : "Read manifest"}
          </button>
        </form>
        <p className="faint" style={{ margin: "8px 0 0" }}>
          Atrium reads <code>/.well-known/atrium.json</code> and shows you what the system asks for. Nothing
          is used before you approve it. A system needs a connect token from this Atrium first (Connect
          tokens).
        </p>
        <ErrorBox error={add.error} />
        {external ? (
          <>
            <h3 style={{ marginTop: 18 }}>A product that cannot connect itself</h3>
            <p className="faint">
              For products such as Gitea or Grafana: describe it here and it appears in the sidebar, on the
              status page and inside Atrium. It gets no capabilities, events or MCP tools; for those, connect
              it through a bridge.
            </p>
            <ExternalForm
              onCancel={() => setExternal(false)}
              onSaved={(s) => {
                onChange();
                navigate(`/admin/systems/${s.id}`);
              }}
            />
          </>
        ) : (
          <button className="link" style={{ marginTop: 10 }} onClick={() => setExternal(true)}>
            Add a product that cannot connect itself (Gitea, Grafana…)
          </button>
        )}
      </div>
      <ErrorBox error={error} />
      <div className="panel flush">
        {systems.length === 0 ? (
          <div className="empty">{data ? "No systems yet. Add one above." : "Loading…"}</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>System</th>
                <th>Status</th>
                <th>Version</th>
                <th>Last read</th>
              </tr>
            </thead>
            <tbody>
              {systems.map((s) => (
                <tr
                  key={s.id}
                  className="clickable"
                  onContextMenu={contextMenu(
                    (): MenuItem[] => [
                      {
                        label: "Details and approval",
                        icon: "open",
                        run: () => navigate(`/admin/systems/${s.id}`),
                      },
                      {
                        label: "Details in a new tab",
                        icon: "external",
                        run: () => void window.open(atriumUrl(`/admin/systems/${s.id}`), "_blank"),
                      },
                      "-",
                      { label: "Copy address", icon: "copy", run: () => copy(s.baseUrl, "Address") },
                      {
                        label: "Copy manifest URL",
                        icon: "copy",
                        run: () => copy(s.manifestUrl, "Manifest URL"),
                      },
                    ],
                    s.name,
                  )}
                  onClick={(e) => {
                    // The name is a link of its own; the rest of the row opens the same page.
                    if (!(e.target as HTMLElement).closest("a, .hover-card"))
                      navigate(`/admin/systems/${s.id}`);
                  }}
                >
                  <td>
                    <div className="sys">
                      <SystemIcon id={s.id} name={s.name} />
                      <div>
                        {/* A real link: reachable by keyboard, and it opens in a new tab with a middle click. */}
                        <Link className="sys-name row-link" to={`/admin/systems/${s.id}`}>
                          {s.name}
                        </Link>
                        <div className="faint">{s.baseUrl}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    {s.status === "pending" || s.needsApproval ? (
                      // Hover shows what it asks for, so a glance tells whether it is worth reviewing now.
                      <HoverCard placement="below" card={() => <ApprovalPeek id={s.id} />}>
                        <StatusBadge system={s} />
                      </HoverCard>
                    ) : (
                      <StatusBadge system={s} />
                    )}
                  </td>
                  <td>{s.version}</td>
                  <td className="muted">{when(s.lastCheckedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <button onClick={() => void reload().then(() => toast("Systems list refreshed"))}>Refresh list</button>
    </>
  );
}
