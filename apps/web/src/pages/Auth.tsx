import { useState, type FormEvent } from "react";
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

export function LoginPage({ onDone }: { onDone: () => void }) {
  const brandName = useBranding().name;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const { busy, error, run, setError } = useAction();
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
        <button className="primary" disabled={busy}>
          Sign in
        </button>
      </form>
    </AuthCard>
  );
}
