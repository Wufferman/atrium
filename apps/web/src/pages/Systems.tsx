import { useState, type FormEvent } from "react";
import { api, isDemo } from "../api.js";
import { navigate } from "../router.js";
import type { SystemDetail, SystemView } from "../types.js";
import { ErrorBox, PageHead, StatusBadge, SystemIcon, useAction, useLoad, when } from "../ui.js";

export function SystemsPage({ onChange }: { onChange: () => void }) {
  const { data, error, reload } = useLoad(() => api.get<{ systems: SystemView[] }>("/api/admin/systems"));
  const [url, setUrl] = useState("");
  const add = useAction();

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
                <tr key={s.id} className="clickable" onClick={() => navigate(`/admin/systems/${s.id}`)}>
                  <td>
                    <div className="sys">
                      <SystemIcon id={s.id} name={s.name} />
                      <div>
                        <div className="sys-name">{s.name}</div>
                        <div className="faint">{s.baseUrl}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <StatusBadge system={s} />
                  </td>
                  <td>{s.version}</td>
                  <td className="muted">{when(s.lastCheckedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <button onClick={() => void reload()}>Refresh list</button>
    </>
  );
}
