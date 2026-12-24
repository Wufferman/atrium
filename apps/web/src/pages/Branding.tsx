import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api.js";
import { BrandMark, brandingVars, DEFAULT_BRANDING, setBranding, type Branding } from "../branding.js";
import { ErrorBox, PageHead, useAction, useLoad } from "../ui.js";

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Could not read the file."));
    r.readAsDataURL(file);
  });

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label>
      {label}
      <div className="color-field">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label={`${label} picker`}
        />
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          pattern="#[0-9a-fA-F]{6}"
          aria-label={label}
        />
      </div>
    </label>
  );
}

/** A small sidebar and button drawn with the form's values, before they are saved. */
function Preview({ b }: { b: Branding }) {
  const vars = brandingVars(b) as React.CSSProperties;
  return (
    <div className="brand-preview" style={vars}>
      <div className="mini" style={{ background: "var(--sidebar)", color: "var(--sidebar-text)" }}>
        <div className="brand" style={{ padding: "0 6px 10px" }}>
          <BrandMark branding={b} /> {b.name || "…"}
        </div>
        <div className="nav-link active">Home</div>
        <div className="nav-link">Status</div>
        <div className="nav-section">Systems</div>
        <div className="nav-link">A system</div>
      </div>
      <div style={{ display: "grid", gap: 10, alignContent: "start" }}>
        {/* A picture of a button, not one to press. */}
        <button className="primary preview-only" type="button" tabIndex={-1} aria-hidden>
          Primary button
        </button>
        <span className="badge change">A badge</span>
        <a>A link</a>
      </div>
    </div>
  );
}

export function BrandingPage() {
  const { data, error, reload } = useLoad(() => api.get<Branding>("/api/branding"));
  const [form, setForm] = useState<Branding | null>(null);
  const act = useAction();
  // The form starts from the saved branding once it has loaded; later reloads only refresh the logo.
  useEffect(() => {
    if (data) setForm((f) => (f ? { ...f, logo: data.logo } : data));
  }, [data]);
  if (!form) return <ErrorBox error={error} />;

  const save = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const { name, accent, sidebar, loginMessage } = form;
      setBranding(await api.put<Branding>("/api/admin/branding", { name, accent, sidebar, loginMessage }));
      await reload();
    }, "Branding saved");
  };
  const upload = (file?: File) =>
    file &&
    void act.run(async () => {
      if (file.size > 256 * 1024)
        throw new Error(
          `${file.name} is ${Math.round(file.size / 1024)} KB; the logo must be at most 256 KB.`,
        );
      setBranding(await api.put<Branding>("/api/admin/branding/logo", { dataUrl: await readFile(file) }));
      await reload();
    }, "Logo uploaded");
  const removeLogo = () =>
    void act.run(async () => {
      setBranding(await api.del<Branding>("/api/admin/branding/logo"));
      await reload();
    }, "Logo removed");

  return (
    <>
      <PageHead
        title="Branding"
        sub="Show Atrium under your organisation's own name, logo and colours: in the sidebar, the sign-in page and the browser tab."
      />
      <ErrorBox error={error ?? act.error} />
      <div className="panel">
        <h2>Preview</h2>
        <Preview b={form} />
      </div>
      <form className="panel stack" onSubmit={save}>
        <h2>Name and colours</h2>
        <label>
          Name
          <input
            value={form.name}
            maxLength={40}
            required
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </label>
        <ColorField
          label="Accent colour"
          value={form.accent}
          onChange={(accent) => setForm({ ...form, accent })}
        />
        <ColorField
          label="Sidebar colour"
          value={form.sidebar}
          onChange={(sidebar) => setForm({ ...form, sidebar })}
        />
        <label>
          Message on the sign-in page
          <textarea
            rows={2}
            maxLength={500}
            placeholder="For example: Sign in with your company account. Questions? it@example.com"
            value={form.loginMessage}
            onChange={(e) => setForm({ ...form, loginMessage: e.target.value })}
          />
        </label>
        <div className="actions">
          <button className="primary" disabled={act.busy}>
            Save
          </button>
          <button
            type="button"
            onClick={() => setForm({ ...DEFAULT_BRANDING, logo: form.logo })}
            disabled={
              act.busy ||
              (Object.keys(DEFAULT_BRANDING) as (keyof Branding)[]).every(
                (k) => (form[k] ?? "") === (DEFAULT_BRANDING[k] ?? ""),
              )
            }
            title="Atrium's own name and colours (press Save to keep them)"
          >
            Back to Atrium's own
          </button>
        </div>
      </form>
      <div className="panel stack">
        <h2>Logo</h2>
        <p className="muted">
          PNG, SVG, JPEG or WebP, at most 256 KB. Shown in the sidebar and on the sign-in page, and used as
          the browser tab's icon. A wide logo replaces the name's mark; a square one sits next to the name.
        </p>
        <div className="actions">
          <label className="button">
            {form.logo ? "Replace logo" : "Upload logo"}
            <input
              type="file"
              accept="image/png,image/svg+xml,image/jpeg,image/webp"
              hidden
              onChange={(e) => upload(e.target.files?.[0])}
            />
          </label>
          {form.logo && (
            <button className="danger" onClick={removeLogo} disabled={act.busy}>
              Remove logo
            </button>
          )}
        </div>
      </div>
    </>
  );
}
