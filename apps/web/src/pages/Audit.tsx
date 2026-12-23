import { api } from "../api.js";
import type { AuditEvent } from "../types.js";
import { ErrorBox, PageHead, useLoad, when } from "../ui.js";

export function AuditPage() {
  const { data, error } = useLoad(() => api.get<{ events: AuditEvent[] }>("/api/admin/audit"));
  return (
    <>
      <PageHead title="Audit log" sub="Every administrative action and registration, newest first." />
      <ErrorBox error={error} />
      <div className="panel flush">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>What</th>
              <th>Target</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {(data?.events ?? []).map((e) => (
              <tr key={e.id}>
                <td className="muted" title={e.at}>
                  {when(e.at)}
                </td>
                <td>{e.actor}</td>
                <td>
                  <code>{e.action}</code>
                </td>
                <td>{e.target && e.target.length > 20 ? `${e.target.slice(0, 8)}…` : e.target}</td>
                <td>
                  <span className={`badge ${e.outcome === "success" ? "active" : "error"}`}>{e.outcome}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
