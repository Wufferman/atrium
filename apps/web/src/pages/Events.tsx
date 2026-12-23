import { Fragment, useState } from "react";
import { api } from "../api.js";
import type { EventView } from "../types.js";
import { ErrorBox, PageHead, useAction, useLoad, when } from "../ui.js";

const BADGE = { delivered: "active", pending: "pending", failed: "error" } as const;

export function EventsPage() {
  const [type, setType] = useState("");
  const [version, setVersion] = useState(0);
  const { data, error } = useLoad(
    () =>
      api.get<{ events: EventView[] }>(`/api/admin/events${type ? `?type=${encodeURIComponent(type)}` : ""}`),
    [type, version],
  );
  const [open, setOpen] = useState<string | null>(null);
  const act = useAction();
  const types = [...new Set((data?.events ?? []).map((e) => e.type))].sort();
  const retry = (e: EventView, target: string) =>
    void act.run(async () => {
      await api.post(`/api/admin/events/${encodeURIComponent(e.id)}/deliveries/${target}/retry`);
      setVersion((v) => v + 1);
    }, `Sent again to ${target}`);

  return (
    <>
      <PageHead
        title="Events"
        sub="What systems told Atrium, and whether each subscriber received it. Failed deliveries are retried after 1, 5, 30, 120 and 720 minutes."
      />
      <ErrorBox error={error ?? act.error} />
      <div className="toolbar">
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Event type">
          <option value="">All event types</option>
          {types.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </div>
      <div className="panel flush">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Event</th>
              <th>From</th>
              <th>Subject</th>
              <th>Delivered to</th>
            </tr>
          </thead>
          <tbody>
            {(data?.events ?? []).map((e) => (
              <Fragment key={e.id}>
                <tr
                  className="clickable"
                  tabIndex={0}
                  aria-expanded={open === e.id}
                  onClick={() => setOpen(open === e.id ? null : e.id)}
                  onKeyDown={(k) => {
                    if (k.key === "Enter" || k.key === " ") {
                      k.preventDefault();
                      setOpen(open === e.id ? null : e.id);
                    }
                  }}
                >
                  <td className="muted" title={e.time}>
                    {when(e.time)}
                  </td>
                  <td>
                    <code>{e.type}</code>
                  </td>
                  <td>{e.system}</td>
                  <td>{e.subject ?? <span className="muted">–</span>}</td>
                  <td>
                    {e.deliveries.length ? (
                      e.deliveries.map((d) => (
                        <span
                          key={d.target}
                          className={`badge ${BADGE[d.status]} spaced`}
                          title={d.lastError ?? undefined}
                        >
                          {d.target}
                        </span>
                      ))
                    ) : (
                      <span className="muted">no subscribers</span>
                    )}
                  </td>
                </tr>
                {open === e.id && (
                  <tr className="detail">
                    <td colSpan={5}>
                      {e.deliveries.map((d) => (
                        <div key={d.target} className="delivery">
                          <strong>{d.target}</strong>: {d.status}
                          {d.attempts ? `, ${d.attempts} attempt${d.attempts > 1 ? "s" : ""}` : ""}
                          {d.lastError && <span className="muted"> — {d.lastError}</span>}
                          {d.status === "pending" && d.nextAttemptAt && (
                            <span className="muted"> — next try {when(d.nextAttemptAt)}</span>
                          )}
                          {d.status !== "delivered" && (
                            <button
                              className="small"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                retry(e, d.target);
                              }}
                              disabled={act.busy}
                            >
                              Retry now
                            </button>
                          )}
                        </div>
                      ))}
                      <pre className="json">{JSON.stringify(e.data, null, 2)}</pre>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {data && !data.events.length && <p className="muted empty">No events yet.</p>}
      </div>
    </>
  );
}
