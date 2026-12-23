import { useState, type FormEvent } from "react";
import { roleIdOf } from "@atrium/contract";
import { api } from "../api.js";
import type { Person, SystemDetail, SystemView } from "../types.js";
import { ErrorBox, PageHead, SystemIcon, useAction, useLoad } from "../ui.js";

interface SystemRoles {
  id: string;
  name: string;
  roles: string[];
}

async function loadAll() {
  const [{ users }, { systems }] = await Promise.all([
    api.get<{ users: Person[] }>("/api/admin/users"),
    api.get<{ systems: SystemView[] }>("/api/admin/systems"),
  ]);
  const details = await Promise.all(
    systems
      .filter((s) => s.status === "active")
      .map((s) => api.get<{ system: SystemDetail }>(`/api/admin/systems/${s.id}`)),
  );
  const roles: SystemRoles[] = details
    .map(({ system: d }) => ({ id: d.id, name: d.name, roles: (d.approved?.roles ?? []).map(roleIdOf) }))
    .filter((s) => s.roles.length);
  return { users, roles };
}

export function PeoplePage({ me }: { me: string }) {
  const { data, error, reload } = useLoad(loadAll);
  const [selected, setSelected] = useState<string>();
  const [form, setForm] = useState({ name: "", email: "", isAdmin: false });
  const [secret, setSecret] = useState<{ who: string; password: string }>();
  const act = useAction();

  const create = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const r = await api.post<{ id: string; password: string }>("/api/admin/users", form);
      setSecret({ who: form.email, password: r.password });
      setForm({ name: "", email: "", isAdmin: false });
      setSelected(r.id);
      await reload();
    });
  };
  const post = (path: string, body: unknown = {}, after?: (r: { password?: string }) => void) =>
    void act.run(async () => {
      const r = await api.post<{ password?: string }>(path, body);
      after?.(r);
      await reload();
    });
  const toggleRole = (p: Person, s: SystemRoles, role: string) => {
    const now = p.roles[s.id] ?? [];
    const roles = now.includes(role) ? now.filter((r) => r !== role) : [...now, role];
    void act.run(async () => {
      await api.put(`/api/admin/users/${p.id}/roles/${s.id}`, { roles });
      await reload();
    });
  };

  const person = data?.users.find((u) => u.id === selected);
  return (
    <>
      <PageHead title="People" sub="Accounts, and what each person may do in each system." />
      <div className="panel">
        <h2>Add a person</h2>
        <form className="inline-form" onSubmit={create}>
          <input
            placeholder="Name"
            aria-label="Name"
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <input
            placeholder="E-mail"
            aria-label="E-mail"
            type="email"
            required
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
          <label className="checks" style={{ whiteSpace: "nowrap" }}>
            <input
              type="checkbox"
              checked={form.isAdmin}
              onChange={(e) => setForm({ ...form, isAdmin: e.target.checked })}
            />{" "}
            Administrator
          </label>
          <button className="primary" disabled={act.busy}>
            Add
          </button>
        </form>
        {secret && (
          <>
            <div className="note">
              One-time password for <strong>{secret.who}</strong>. Give it to them; they choose their own at
              first sign-in. It is not shown again.
            </div>
            <div className="secret">
              <code>{secret.password}</code>
            </div>
          </>
        )}
        <ErrorBox error={act.error} />
      </div>
      <ErrorBox error={error} />
      <div className="panel flush">
        <table className="role-grid">
          <thead>
            <tr>
              <th>Person</th>
              {data?.roles.map((s) => (
                <th key={s.id}>{s.name}</th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {data?.users.map((p) => (
              <tr
                key={p.id}
                className="clickable"
                onClick={() => setSelected(p.id === selected ? undefined : p.id)}
              >
                <td>
                  <div className="sys-name">
                    {p.name} {p.isAdmin && <span className="badge pending">Administrator</span>}{" "}
                    {p.disabled && <span className="badge disabled">Disabled</span>}
                  </div>
                  <div className="faint">
                    {p.email}
                    {p.totpEnabled ? " · two-step on" : ""}
                    {p.mustChangePassword ? " · has not signed in yet" : ""}
                  </div>
                </td>
                {data.roles.map((s) => (
                  <td key={s.id} onClick={(e) => e.stopPropagation()}>
                    <div className="checks">
                      {s.roles.map((r) => (
                        <label key={r}>
                          <input
                            type="checkbox"
                            checked={(p.roles[s.id] ?? []).includes(r)}
                            onChange={() => toggleRole(p, s, r)}
                            disabled={act.busy}
                          />
                          {r}
                        </label>
                      ))}
                    </div>
                  </td>
                ))}
                <td className="faint">{p.id === selected ? "▲" : "▼"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {person && (
        <div className="panel">
          <div className="sys" style={{ marginBottom: 12 }}>
            <SystemIcon id={person.id} name={person.name} />
            <div>
              <div className="sys-name">{person.name}</div>
              <div className="faint">{person.email}</div>
            </div>
          </div>
          <div className="actions">
            <button
              onClick={() =>
                post(`/api/admin/users/${person.id}/reset-password`, {}, (r) =>
                  setSecret({ who: person.email, password: r.password! }),
                )
              }
            >
              Reset password
            </button>
            {person.totpEnabled && (
              <button onClick={() => post(`/api/admin/users/${person.id}/reset-totp`)}>
                Reset two-step verification
              </button>
            )}
            {person.id !== me && (
              <button
                onClick={() => post(`/api/admin/users/${person.id}/admin`, { isAdmin: !person.isAdmin })}
              >
                {person.isAdmin ? "Remove administrator" : "Make administrator"}
              </button>
            )}
            {person.id !== me &&
              (person.disabled ? (
                <button onClick={() => post(`/api/admin/users/${person.id}/enable`)}>Enable</button>
              ) : (
                <button className="danger" onClick={() => post(`/api/admin/users/${person.id}/disable`)}>
                  Disable
                </button>
              ))}
          </div>
        </div>
      )}
    </>
  );
}
