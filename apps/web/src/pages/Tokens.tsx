import { useState, type FormEvent } from "react";
import { api, isDemo } from "../api.js";
import { Link } from "../router.js";
import type { RegistrationToken } from "../types.js";
import { ErrorBox, PageHead, useAction, useLoad, when } from "../ui.js";

export function TokensPage() {
  const { data, error, reload } = useLoad(() =>
    api.get<{ tokens: RegistrationToken[] }>("/api/admin/registration-tokens"),
  );
  const [systemId, setSystemId] = useState("");
  const [label, setLabel] = useState("");
  const [created, setCreated] = useState<{ token: string; systemId: string }>();
  const act = useAction();
  const atriumUrl = isDemo ? "https://atrium.example.com" : window.location.origin;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const r = await api.post<{ token: string }>("/api/admin/registration-tokens", {
        systemId,
        label: label || undefined,
      });
      setCreated({ token: r.token, systemId });
      setSystemId("");
      setLabel("");
      await reload();
    }, ["Connect token created", { detail: "Copy it now: it is shown only once." }]);
  };
  const revoke = (t: RegistrationToken) => {
    if (!confirm(`Revoke this token? ${t.system_id} stops being used at once if it has no other token.`))
      return;
    void act.run(async () => {
      await api.post(`/api/admin/registration-tokens/${t.id}/revoke`);
      await reload();
    }, "Token revoked");
  };

  return (
    <>
      <PageHead
        title="Connect tokens"
        sub="A system joins this Atrium only with its owner's consent: its operator sets the token you create here, and the system proves it holds it each time Atrium reads it. The token itself is never sent, and each one connects exactly one system."
      />
      <div className="panel">
        <h2>Connect a system</h2>
        <form onSubmit={submit} className="inline-form">
          <input
            placeholder="System id, as in its manifest (e.g. archlens)"
            value={systemId}
            onChange={(e) => setSystemId(e.target.value.trim().toLowerCase())}
            pattern="[a-z][a-z0-9-]{1,31}"
            required
            aria-label="System id"
          />
          <input
            placeholder="Note (optional), e.g. production"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            aria-label="Note"
          />
          <button className="primary" disabled={act.busy}>
            Create token
          </button>
        </form>
        {created && (
          <>
            <div className="note">
              Give this to the operator of <strong>{created.systemId}</strong>, to set in the system's
              environment and restart it. It is shown only now. Treat it like a password: it works for{" "}
              <strong>{created.systemId}</strong> only.
            </div>
            <div className="secret">
              <code>
                ATRIUM_URL={atriumUrl}
                <br />
                ATRIUM_CONNECT_TOKEN={created.token}
              </code>
              <button
                onClick={() =>
                  void navigator.clipboard?.writeText(
                    `ATRIUM_URL=${atriumUrl}\nATRIUM_CONNECT_TOKEN=${created.token}\n`,
                  )
                }
              >
                Copy
              </button>
            </div>
            <p className="muted">
              Then add the system under <Link to="/admin/systems">Systems</Link>, or let it register itself at
              start-up.
            </p>
          </>
        )}
        <ErrorBox error={act.error} />
      </div>
      <ErrorBox error={error} />
      <div className="panel flush">
        {!data?.tokens.length ? (
          <div className="empty">{data ? "No connect tokens yet." : "Loading…"}</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>System</th>
                <th>Note</th>
                <th>Created</th>
                <th>Last proved</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.tokens.map((t) => (
                <tr key={t.id}>
                  <td>
                    {t.system_id ? (
                      <Link to={`/admin/systems/${t.system_id}`}>{t.system_id}</Link>
                    ) : (
                      <span className="faint">none</span>
                    )}
                  </td>
                  <td>
                    {t.label !== t.system_id && <div>{t.label}</div>}
                    <div className="faint">by {t.created_by}</div>
                  </td>
                  <td className="muted">{when(t.created_at)}</td>
                  <td className="muted">{t.last_used_at ? when(t.last_used_at) : "not yet"}</td>
                  <td style={{ textAlign: "right" }}>
                    {t.revoked_at ? (
                      <span className="badge disabled">Revoked</span>
                    ) : (
                      <button className="danger" onClick={() => revoke(t)} disabled={act.busy}>
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
