import { useState, type FormEvent } from "react";
import { api } from "../api.js";
import { Link } from "../router.js";
import type { RegistrationToken } from "../types.js";
import { ErrorBox, PageHead, useAction, useLoad, when } from "../ui.js";

export function TokensPage() {
  const { data, error, reload } = useLoad(() =>
    api.get<{ tokens: RegistrationToken[] }>("/api/admin/registration-tokens"),
  );
  const [label, setLabel] = useState("");
  const [days, setDays] = useState("90");
  const [created, setCreated] = useState<{ token: string; label: string }>();
  const act = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const r = await api.post<{ token: string }>("/api/admin/registration-tokens", {
        label,
        expiresInDays: days ? Number(days) : undefined,
      });
      setCreated({ token: r.token, label });
      setLabel("");
      await reload();
    });
  };
  const revoke = (t: RegistrationToken) =>
    void act.run(async () => {
      await api.post(`/api/admin/registration-tokens/${t.id}/revoke`);
      await reload();
    });

  return (
    <>
      <PageHead
        title="Registration tokens"
        sub="A system started with ATRIUM_URL and ATRIUM_REGISTRATION_TOKEN registers itself. It still waits for your approval."
      />
      <div className="panel">
        <h2>New token</h2>
        <form onSubmit={submit} className="inline-form">
          <input
            placeholder="What it is for, e.g. archlens in production"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            required
            aria-label="Label"
          />
          <select
            value={days}
            onChange={(e) => setDays(e.target.value)}
            style={{ width: 170 }}
            aria-label="Expiry"
          >
            <option value="7">Expires in 7 days</option>
            <option value="90">Expires in 90 days</option>
            <option value="365">Expires in a year</option>
            <option value="">Never expires</option>
          </select>
          <button className="primary" disabled={act.busy}>
            Create
          </button>
        </form>
        {created && (
          <>
            <div className="note">
              Copy the token for <strong>{created.label}</strong> now; it is not shown again. Set it on the
              system as <code>ATRIUM_REGISTRATION_TOKEN</code>.
            </div>
            <div className="secret">
              <code>{created.token}</code>
              <button onClick={() => void navigator.clipboard?.writeText(created.token)}>Copy</button>
            </div>
          </>
        )}
        <ErrorBox error={act.error} />
      </div>
      <ErrorBox error={error} />
      <div className="panel flush">
        {!data?.tokens.length ? (
          <div className="empty">{data ? "No registration tokens yet." : "Loading…"}</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Label</th>
                <th>Used by</th>
                <th>Created</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.tokens.map((t) => {
                const expired = t.expires_at && t.expires_at < new Date().toISOString();
                return (
                  <tr key={t.id}>
                    <td>
                      <div className="sys-name">{t.label}</div>
                      <div className="faint">by {t.created_by}</div>
                    </td>
                    <td>
                      {t.system_id ? (
                        <Link to={`/admin/systems/${t.system_id}`}>{t.system_id}</Link>
                      ) : (
                        <span className="faint">not used yet</span>
                      )}
                    </td>
                    <td className="muted">{when(t.created_at)}</td>
                    <td className="muted">
                      {t.expires_at ? new Date(t.expires_at).toLocaleDateString() : "never"}
                    </td>
                    <td style={{ textAlign: "right" }}>
                      {t.revoked_at ? (
                        <span className="badge disabled">Revoked</span>
                      ) : expired ? (
                        <span className="badge disabled">Expired</span>
                      ) : (
                        <button className="danger" onClick={() => revoke(t)} disabled={act.busy}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
