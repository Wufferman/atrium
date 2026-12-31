import { useState, type FormEvent } from "react";
import { api } from "../api.js";
import type { User } from "../types.js";
import { ErrorBox, PageHead, useAction } from "../ui.js";
import { McpSection } from "./Mcp.js";

export function AccountPage({ user, onChange }: { user: User; onChange: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const pw = useAction();
  const totp = useAction();
  const [enrol, setEnrol] = useState<{ secret: string; uri: string }>();
  const [code, setCode] = useState("");

  const changePassword = (e: FormEvent) => {
    e.preventDefault();
    void pw.run(async () => {
      await api.post("/api/account/password", { current, password });
      setCurrent("");
      setPassword("");
      setDone(true);
      onChange();
    }, "Password changed");
  };
  const start = () => void totp.run(async () => setEnrol(await api.post("/api/account/totp/start")));
  const enable = (e: FormEvent) => {
    e.preventDefault();
    void totp.run(async () => {
      await api.post("/api/account/totp/enable", { secret: enrol!.secret, code });
      setEnrol(undefined);
      setCode("");
      onChange();
    }, "Two-step verification is on");
  };
  const disable = (e: FormEvent) => {
    e.preventDefault();
    void totp.run(async () => {
      await api.post("/api/account/totp/disable", { code });
      setCode("");
      onChange();
    }, "Two-step verification is off");
  };

  return (
    <>
      <PageHead title="Your account" sub={`${user.name} · ${user.email}`} />
      {user.mustChangePassword && (
        <div className="note">
          Choose your own password before you continue. The current one is the one you just signed in with.
        </div>
      )}
      <div className="grid-2">
        <div className="panel">
          <h2>Password</h2>
          <form onSubmit={changePassword}>
            <label>
              Current password
              <input
                type="password"
                required
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </label>
            <label>
              New password <span className="faint">(at least 12 characters)</span>
              <input
                type="password"
                required
                minLength={12}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <ErrorBox error={pw.error} />
            {done && <div className="note">Password changed. Your other sessions were signed out.</div>}
            <button className="primary" disabled={pw.busy}>
              Change password
            </button>
          </form>
        </div>
        {!user.mustChangePassword && (
          <div className="panel">
            <h2>Two-step verification</h2>
            {user.totpEnabled ? (
              <form onSubmit={disable}>
                <p>
                  <span className="badge active">On</span> Sign-in asks for a code from your authenticator
                  app.
                </p>
                <label>
                  Code, to turn it off
                  <input
                    inputMode="numeric"
                    pattern="\d{6}"
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </label>
                <button className="danger" disabled={totp.busy}>
                  Turn off
                </button>
              </form>
            ) : enrol ? (
              <form onSubmit={enable}>
                <p className="muted">
                  Add this key to your authenticator app (manual entry, time-based), then enter the code it
                  shows.
                </p>
                <div className="secret">
                  <code>{enrol.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
                </div>
                <p className="faint" style={{ overflowWrap: "anywhere" }}>
                  <a href={enrol.uri}>{enrol.uri}</a>
                </p>
                <label>
                  Code
                  <input
                    inputMode="numeric"
                    pattern="\d{6}"
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    autoFocus
                  />
                </label>
                <button className="primary" disabled={totp.busy}>
                  Turn on
                </button>
              </form>
            ) : (
              <>
                <p className="muted">
                  Protect your account with a code from an authenticator app at every sign-in.
                </p>
                <button className="primary" onClick={start} disabled={totp.busy}>
                  Set up
                </button>
              </>
            )}
            <ErrorBox error={totp.error} />
          </div>
        )}
      </div>
      {!user.mustChangePassword && <McpSection />}
    </>
  );
}
