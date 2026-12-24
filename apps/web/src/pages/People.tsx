import { useRef, useState, type FormEvent } from "react";
import { labelText, roleIdOf } from "@atrium/contract";
import { api } from "../api.js";
import type { Person, SystemDetail, SystemView } from "../types.js";
import { ErrorBox, PageHead, SystemIcon, useAction, useLoad, type ToastArgs } from "../ui.js";

interface SystemRoles {
  id: string;
  name: string;
  roles: { id: string; label: string }[];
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
    .map(({ system: d }) => ({
      id: d.id,
      name: d.name,
      roles: (d.approved?.roles ?? []).map((r) => ({
        id: roleIdOf(r),
        label: typeof r === "string" ? r : r.label ? labelText(r.label) : r.id,
      })),
    }))
    .filter((s) => s.roles.length);
  return { users, roles };
}

export function PeoplePage({ me }: { me: string }) {
  const { data, error, reload } = useLoad(loadAll);
  const [selected, setSelected] = useState<string>();
  const detailRef = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState("");
  const [only, setOnly] = useState("");
  const [form, setForm] = useState({ name: "", email: "", isAdmin: false });
  const [secret, setSecret] = useState<{ who: string; password: string }>();
  const act = useAction();

  const create = (e: FormEvent) => {
    e.preventDefault();
    void act.run(
      async () => {
        const r = await api.post<{ id: string; password: string }>("/api/admin/users", form);
        setSecret({ who: form.email, password: r.password });
        setForm({ name: "", email: "", isAdmin: false });
        setSelected(r.id);
        await reload();
      },
      `Added ${form.name || form.email}`,
    );
  };
  const post = (
    path: string,
    body: unknown = {},
    after?: (r: { password?: string }) => void,
    done?: string | ToastArgs,
  ): void =>
    void act.run(
      async () => {
        const r = await api.post<{ password?: string }>(path, body);
        after?.(r);
        await reload();
      },
      () => done,
    );
  const toggleRole = (p: Person, s: SystemRoles, role: string) => {
    const now = p.roles[s.id] ?? [];
    const roles = now.includes(role) ? now.filter((r) => r !== role) : [...now, role];
    const put = (to: string[]) => api.put(`/api/admin/users/${p.id}/roles/${s.id}`, { roles: to });
    void act.run(
      async () => {
        await put(roles);
        await reload();
      },
      (): ToastArgs => [
        `${p.name} in ${s.name}: ${
          roles.length
            ? roles.map((r) => s.roles.find((x) => x.id === r)?.label ?? r).join(", ")
            : "no access"
        }`,
        {
          action: {
            label: "Undo",
            run: () =>
              void act.run(async () => {
                await put(now);
                await reload();
              }),
          },
        },
      ],
    );
  };

  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (data?.users ?? []).filter(
    (p) =>
      words.every((w) => `${p.name} ${p.email}`.toLowerCase().includes(w)) &&
      (!only ||
        (only === "-" ? !Object.values(p.roles).some((r) => r.length) : (p.roles[only] ?? []).length > 0)),
  );
  const person = data?.users.find((u) => u.id === selected) ?? shown[0];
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
      <div className="people-layout">
        <div className="panel flush people-list">
          <div className="people-filters">
            <input
              type="search"
              placeholder="Find a person"
              aria-label="Find a person"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
            <select value={only} onChange={(e) => setOnly(e.target.value)} aria-label="Filter by system">
              <option value="">Everyone</option>
              {data?.roles.map((s) => (
                <option key={s.id} value={s.id}>
                  Has a role in {s.name}
                </option>
              ))}
              <option value="-">No role anywhere</option>
            </select>
          </div>
          {shown.map((p) => {
            const access = (data?.roles ?? []).filter((s) => (p.roles[s.id] ?? []).length);
            return (
              <button
                key={p.id}
                className={`person-row${p.id === person?.id ? " active" : ""}`}
                onClick={() => {
                  setSelected(p.id);
                  // Narrow screens show the details below the list: go there.
                  if (window.matchMedia("(max-width: 1000px)").matches)
                    requestAnimationFrame(() =>
                      detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
                    );
                }}
              >
                <SystemIcon id={p.id} name={p.name} person />
                <div className="grow">
                  <div className="sys-name">
                    {p.name} {p.isAdmin && <span className="badge pending">Administrator</span>}{" "}
                    {p.disabled && <span className="badge disabled">Disabled</span>}
                  </div>
                  <div className="faint">{p.email}</div>
                </div>
                <div
                  className="access"
                  title={access.map((s) => `${s.name}: ${p.roles[s.id]!.join(", ")}`).join("\n")}
                >
                  {access.map((s) => (
                    <SystemIcon key={s.id} id={s.id} name={s.name} />
                  ))}
                  {!access.length && <span className="faint small">no roles</span>}
                </div>
              </button>
            );
          })}
          {data && !shown.length && <p className="muted empty">Nobody matches.</p>}
        </div>
        {person && (
          <div className="panel person-detail" ref={detailRef}>
            <div className="sys" style={{ marginBottom: 12 }}>
              <SystemIcon id={person.id} name={person.name} person big />
              <div>
                <div className="sys-name">{person.name}</div>
                <div className="faint">
                  {person.email}
                  {person.totpEnabled ? " · two-step on" : ""}
                  {person.mustChangePassword ? " · has not signed in yet" : ""}
                </div>
              </div>
            </div>
            <div className="actions">
              <button
                onClick={() =>
                  post(
                    `/api/admin/users/${person.id}/reset-password`,
                    {},
                    (r) => setSecret({ who: person.email, password: r.password! }),
                    `New password for ${person.name}`,
                  )
                }
              >
                Reset password
              </button>
              {person.totpEnabled && (
                <button
                  onClick={() =>
                    post(
                      `/api/admin/users/${person.id}/reset-totp`,
                      {},
                      undefined,
                      `${person.name} sets up two-step verification again at the next sign-in`,
                    )
                  }
                >
                  Reset two-step verification
                </button>
              )}
              {person.id !== me && (
                <button
                  onClick={() =>
                    post(`/api/admin/users/${person.id}/admin`, { isAdmin: !person.isAdmin }, undefined, [
                      `${person.name} is ${person.isAdmin ? "no longer an administrator" : "an administrator"}`,
                      {
                        action: {
                          label: "Undo",
                          run: () => post(`/api/admin/users/${person.id}/admin`, { isAdmin: person.isAdmin }),
                        },
                      },
                    ])
                  }
                >
                  {person.isAdmin ? "Remove administrator" : "Make administrator"}
                </button>
              )}
              {person.id !== me &&
                (person.disabled ? (
                  <button
                    onClick={() =>
                      post(
                        `/api/admin/users/${person.id}/enable`,
                        {},
                        undefined,
                        `${person.name} can sign in again`,
                      )
                    }
                  >
                    Enable
                  </button>
                ) : (
                  <button
                    className="danger"
                    onClick={() =>
                      post(`/api/admin/users/${person.id}/disable`, {}, undefined, [
                        `${person.name} is disabled`,
                        {
                          detail: "They are signed out and cannot sign in.",
                          action: { label: "Undo", run: () => post(`/api/admin/users/${person.id}/enable`) },
                        },
                      ])
                    }
                  >
                    Disable
                  </button>
                ))}
            </div>
            <h2 className="access-head">Access</h2>
            <p className="faint">
              Click a role to give or take it. Systems without roles are open to everyone.
            </p>
            {data?.roles.map((s) => {
              const has = person.roles[s.id] ?? [];
              return (
                <div className="access-system" key={s.id}>
                  <div className="with-icon">
                    <SystemIcon id={s.id} name={s.name} />
                    <div>
                      <div className="sys-name">{s.name}</div>
                      <div className="faint small">
                        {has.length ? `${has.length} of ${s.roles.length} roles` : "No access"}
                      </div>
                    </div>
                  </div>
                  <div className="role-chips">
                    {s.roles.map((r) => (
                      <button
                        key={r.id}
                        className={`chip${has.includes(r.id) ? " on" : ""}`}
                        aria-pressed={has.includes(r.id)}
                        disabled={act.busy}
                        onClick={() => toggleRole(person, s, r.id)}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
