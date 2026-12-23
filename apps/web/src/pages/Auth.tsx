import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../api.js";
import { Brand, useBranding } from "../branding.js";
import { ErrorBox, useAction } from "../ui.js";

function AuthCard({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  const { loginMessage } = useBranding();
  return (
    <div className="center">
      <div className="auth">
        <Brand />
        <div className="panel">
          <h1>{title}</h1>
          <p>{sub}</p>
          {loginMessage && <div className="note">{loginMessage}</div>}
          {children}
        </div>
      </div>
    </div>
  );
}

export function SetupPage({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.post("/api/setup", form);
      onDone();
    });
  };
  const field = (k: keyof typeof form) => ({
    value: form[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value }),
  });
  return (
    <AuthCard
      title="Set up Atrium"
      sub="Create the first administrator. This page only works until the first account exists."
    >
      <form onSubmit={submit}>
        <label>
          Name
          <input required autoComplete="name" {...field("name")} />
        </label>
        <label>
          E-mail
          <input required type="email" autoComplete="email" {...field("email")} />
        </label>
        <label>
          Password <span className="faint">(at least 12 characters)</span>
          <input required type="password" minLength={12} autoComplete="new-password" {...field("password")} />
        </label>
        <ErrorBox error={error} />
        <button className="primary" disabled={busy}>
          Create administrator
        </button>
      </form>
    </AuthCard>
  );
}

/** Where the person was going: back into a sign-in interaction, if that sent them here. */
function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && /^\/oidc-interaction\/[\w-]+$/.test(next) ? next : "/";
}

export function LoginPage({ onDone }: { onDone: () => void }) {
  const brandName = useBranding().name;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const { busy, error, run, setError } = useAction();
  const [sso, setSso] = useState<{ name: string | null; start?: string }>({ name: null });
  const [showPassword, setShowPassword] = useState(false);
  useEffect(() => {
    void api.get<{ name: string | null; start?: string }>("/api/sso").then(setSso, () => undefined);
    const failed = new URLSearchParams(window.location.search).get("sso_error");
    if (failed) setError(failed);
  }, [setError]);
  const ssoHref = sso.start ? `${sso.start}?next=${encodeURIComponent(nextPath())}` : undefined;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      try {
        await api.post("/api/login", { email, password, code: code || undefined });
      } catch (err) {
        if (err instanceof ApiError && err.data.totpRequired) {
          setNeedCode(true);
          if (!code) return setError(undefined);
        }
        throw err;
      }
      onDone();
    });
  };
  return (
    <AuthCard title="Sign in" sub={`One sign-in for every system in ${brandName}.`}>
      {ssoHref && (
        <>
          <a className="button primary sso" href={ssoHref}>
            Sign in with {sso.name}
          </a>
          {!showPassword && (
            <button type="button" className="link-button" onClick={() => setShowPassword(true)}>
              Sign in with a password instead
            </button>
          )}
        </>
      )}
      {ssoHref && !showPassword && <ErrorBox error={error} />}
      {(!ssoHref || showPassword) && (
        <form onSubmit={submit}>
          <label>
            E-mail
            <input
              required
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            Password
            <input
              required
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {needCode && (
            <label>
              Code from your authenticator app
              <input
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoFocus
              />
            </label>
          )}
          <ErrorBox error={error} />
          <button className={ssoHref ? "" : "primary"} disabled={busy}>
            Sign in
          </button>
        </form>
      )}
    </AuthCard>
  );
}

interface ConsentDetails {
  client: { name: string; uri: string | null; redirectHost: string };
}

/** An MCP client (ChatGPT, Claude, …) asks to use Atrium as this person. Reached from Atrium's authorization server. */
export function ConsentPage({ uid, email }: { uid: string; email: string }) {
  const brandName = useBranding().name;
  const [details, setDetails] = useState<ConsentDetails>();
  const { busy, error, run, setError } = useAction();
  useEffect(() => {
    api
      .get<ConsentDetails>(`/oidc-interaction/${encodeURIComponent(uid)}/details`)
      .then(setDetails, (e: Error) => setError(e.message));
  }, [uid, setError]);
  const answer = (allow: boolean) =>
    void run(async () => {
      const r = await api.post<{ redirect: string }>(`/oidc-interaction/${encodeURIComponent(uid)}/consent`, {
        allow,
      });
      window.location.href = r.redirect;
    });
  return (
    <AuthCard title="Connect an AI app" sub={`Signed in to ${brandName} as ${email}.`}>
      {details && (
        <>
          <div className="consent-app">
            <strong>{details.client.name}</strong>
            <span className="muted">
              returns to <b>{details.client.redirectHost}</b>
            </span>
          </div>
          <p>It asks to use the tools of your systems in {brandName}, as you:</p>
          <ul className="consent-list">
            <li>It sees and does only what your roles allow in each system.</li>
            <li>It stays connected until you disconnect it on your account page.</li>
          </ul>
          <p className="faint">
            Only allow it if you started connecting {details.client.name} just now. The name is chosen by the
            app; the address it returns to is not.
          </p>
        </>
      )}
      <ErrorBox error={error} />
      <div className="consent-actions">
        <button disabled={busy || !details} onClick={() => answer(false)}>
          Deny
        </button>
        <button className="primary" disabled={busy || !details} onClick={() => answer(true)}>
          Allow
        </button>
      </div>
    </AuthCard>
  );
}
