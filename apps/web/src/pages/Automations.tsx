import { Fragment, useEffect, useState } from "react";
import { api } from "../api.js";
import { Link, navigate } from "../router.js";
import { ErrorBox, PageHead, useAction, useLoad, when, type ToastArgs } from "../ui.js";
import {
  DataOut,
  DropZone,
  nameFor,
  RunContextProvider,
  TArea,
  TInput,
  type RunContext,
} from "./automation-data.js";

type Severity = "info" | "low" | "medium" | "high" | "critical";
type Trigger =
  | { type: "event"; event: string; source?: string }
  | { type: "schedule"; minutes: number }
  | { type: "manual" };
type Step =
  | { type: "condition"; left: string; op: string; right?: string }
  | {
      type: "notify";
      title: string;
      body?: string;
      severity: Severity;
      audience?: { users?: string[]; system?: string; roles?: string[] };
    }
  | { type: "capability"; capability: string; system: string; params?: Record<string, string> }
  | { type: "tool"; tool: string; arguments?: Record<string, string> }
  | { type: "code"; code: string };

interface Automation {
  id?: string;
  name: string;
  enabled: boolean;
  trigger: Trigger;
  steps: Step[];
  lastRunAt?: string | null;
  lastStatus?: string | null;
}
interface LogEntry {
  step: number;
  type: string;
  status: string;
  ms?: number;
  output?: unknown;
  error?: string;
}
interface Run {
  id: string;
  startedAt: string;
  status: string;
  trigger: string;
  log: LogEntry[];
}
interface Catalog {
  events: { type: string; source: string; sourceName: string }[];
  capabilities: {
    capability: string;
    title: string;
    method: string;
    providers: { id: string; name: string }[];
  }[];
  tools: { name: string; system: string; description?: string }[];
  roles: { system: string; name: string; roles: string[] }[];
}

const STEP_META: Record<Step["type"], { label: string; icon: string; hint: string }> = {
  condition: { label: "Only continue if", icon: "⑂", hint: "Stops the run when the check is false." },
  notify: { label: "Notify people", icon: "🔔", hint: "In Atrium's notification centre." },
  capability: { label: "Call a capability", icon: "⇄", hint: "Ask a system through the contract." },
  tool: { label: "Run a system's tool", icon: "🛠", hint: "An MCP tool, run as you." },
  code: { label: "Code", icon: "{ }", hint: "JavaScript that returns data for the next steps." },
};
const RUN_BADGE: Record<string, string> = {
  succeeded: "active",
  stopped: "change",
  failed: "error",
  running: "pending",
};

const newStep = (type: Step["type"]): Step =>
  type === "condition"
    ? { type, left: "{{event.data.}}", op: "equals", right: "" }
    : type === "notify"
      ? { type, title: "", severity: "info" }
      : type === "capability"
        ? { type, capability: "", system: "", params: {} }
        : type === "tool"
          ? { type, tool: "", arguments: {} }
          : { type, code: "// input.event and input.steps hold what happened so far.\nreturn { ok: true };" };

function triggerText(t: Trigger): string {
  if (t.type === "event") return `When ${t.event || "an event"} happens${t.source ? ` in ${t.source}` : ""}`;
  if (t.type === "schedule")
    return t.minutes % 60 === 0 ? `Every ${t.minutes / 60} h` : `Every ${t.minutes} min`;
  return "When run by hand";
}

// ------------------------------------------------------------------------------------------------------ list
export function AutomationsPage() {
  const { data, error, reload } = useLoad(() =>
    api.get<{ automations: Automation[] }>("/api/admin/automations"),
  );
  const act = useAction();
  const toggle = (a: Automation) =>
    void act.run(
      async () => {
        await api.put(`/api/admin/automations/${a.id}`, {
          name: a.name,
          enabled: !a.enabled,
          trigger: a.trigger,
          steps: a.steps,
        });
        await reload();
      },
      (): ToastArgs => [
        `${a.name} is ${a.enabled ? "off" : "on"}`,
        { action: { label: "Undo", run: () => toggle({ ...a, enabled: !a.enabled }) } },
      ],
    );
  return (
    <>
      <PageHead
        title="Automations"
        sub="When something happens, do something: notify people, ask systems, run their tools, or run code. Built only on what Atrium offers, so it works with every system."
      />
      <ErrorBox error={error ?? act.error} />
      <div className="toolbar">
        <button className="primary" onClick={() => navigate("/admin/automations/new")}>
          New automation
        </button>
      </div>
      <div className="panel flush">
        <table>
          <thead>
            <tr>
              <th>Automation</th>
              <th>Trigger</th>
              <th>Steps</th>
              <th>Last run</th>
              <th>On</th>
            </tr>
          </thead>
          <tbody>
            {data?.automations.map((a) => (
              <tr key={a.id}>
                <td>
                  <Link to={`/admin/automations/${a.id}`}>{a.name}</Link>
                </td>
                <td className="muted">{triggerText(a.trigger)}</td>
                <td>
                  <div className="step-pills">
                    {a.steps.map((s, i) => (
                      <span key={i} className="step-pill" title={STEP_META[s.type].label}>
                        {STEP_META[s.type].icon}
                      </span>
                    ))}
                  </div>
                </td>
                <td>
                  {a.lastRunAt ? (
                    <>
                      <span className={`badge ${RUN_BADGE[a.lastStatus ?? ""] ?? "change"}`}>
                        {a.lastStatus}
                      </span>{" "}
                      <span className="faint">{when(a.lastRunAt)}</span>
                    </>
                  ) : (
                    <span className="faint">never</span>
                  )}
                </td>
                <td>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={a.enabled}
                      onChange={() => toggle(a)}
                      disabled={act.busy}
                    />
                    <span />
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.automations.length && (
          <p className="muted empty">
            No automations yet. Make one: for example, tell the security team when a system reports a critical
            finding.
          </p>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------- editor
function KeyValues({
  value,
  onChange,
  keyHint,
}: {
  value: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  keyHint: string;
}) {
  const rows = Object.entries(value);
  const set = (i: number, k: string, v: string) =>
    onChange(Object.fromEntries(rows.map((r, j) => (j === i ? [k, v] : r))));
  return (
    <DropZone
      hint="Drop a value here to add it"
      onDropPath={(path) => {
        let key = nameFor(path);
        while (key in value) key += "_";
        onChange({ ...value, [key]: `{{${path}}}` });
      }}
    >
      <div className="kv">
        {rows.map(([k, v], i) => (
          <div className="kv-row" key={i}>
            <input
              value={k}
              placeholder={keyHint}
              onChange={(e) => set(i, e.target.value, v)}
              aria-label="Name"
            />
            <TInput
              value={v}
              placeholder="value, or drop data here"
              onChange={(x) => set(i, k, x)}
              aria-label="Value"
            />
            <button
              type="button"
              className="link-button"
              onClick={() => onChange(Object.fromEntries(rows.filter((_, j) => j !== i)))}
            >
              ✕
            </button>
          </div>
        ))}
        <button type="button" className="link-button" onClick={() => onChange({ ...value, "": "" })}>
          + Add
        </button>
      </div>
    </DropZone>
  );
}

function StepFields({ step, set, catalog }: { step: Step; set: (s: Step) => void; catalog?: Catalog }) {
  switch (step.type) {
    case "condition":
      return (
        <div className="row-fields">
          <TInput value={step.left} onChange={(left) => set({ ...step, left })} aria-label="Value to check" />
          <select
            value={step.op}
            onChange={(e) => set({ ...step, op: e.target.value })}
            aria-label="Comparison"
          >
            <option value="equals">equals</option>
            <option value="not-equals">does not equal</option>
            <option value="contains">contains</option>
            <option value="greater">is greater than</option>
            <option value="less">is less than</option>
            <option value="exists">has a value</option>
            <option value="missing">is empty</option>
          </select>
          {step.op !== "exists" && step.op !== "missing" && (
            <TInput
              value={step.right ?? ""}
              onChange={(right) => set({ ...step, right })}
              aria-label="Compare with"
            />
          )}
        </div>
      );
    case "notify": {
      const who = step.audience?.users ? "users" : step.audience?.system ? "roles" : "admins";
      const sys = catalog?.roles.find((r) => r.system === step.audience?.system);
      return (
        <div className="stack tight">
          <TInput
            placeholder="Title: type, or drop data here"
            value={step.title}
            onChange={(title) => set({ ...step, title })}
            aria-label="Title"
          />
          <TArea
            placeholder="Text (optional)"
            value={step.body ?? ""}
            onChange={(body) => set({ ...step, body })}
            aria-label="Text"
          />
          <div className="row-fields">
            <select
              value={step.severity}
              onChange={(e) => set({ ...step, severity: e.target.value as Severity })}
              aria-label="Severity"
            >
              {["info", "low", "medium", "high", "critical"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <select
              value={who}
              aria-label="Who"
              onChange={(e) =>
                set({
                  ...step,
                  audience:
                    e.target.value === "admins"
                      ? undefined
                      : e.target.value === "users"
                        ? { users: [] }
                        : { system: catalog?.roles[0]?.system, roles: [] },
                })
              }
            >
              <option value="admins">to administrators</option>
              <option value="roles">to people with a role</option>
              <option value="users">to named people</option>
            </select>
            {who === "users" && (
              <input
                placeholder="E-mail addresses, separated by commas"
                value={(step.audience?.users ?? []).join(", ")}
                onChange={(e) =>
                  set({ ...step, audience: { users: e.target.value.split(",").map((x) => x.trim()) } })
                }
                aria-label="People"
              />
            )}
            {who === "roles" && (
              <select
                value={step.audience?.system ?? ""}
                onChange={(e) => set({ ...step, audience: { system: e.target.value, roles: [] } })}
                aria-label="System"
              >
                {catalog?.roles.map((r) => (
                  <option key={r.system} value={r.system}>
                    in {r.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {who === "roles" && sys && (
            <div className="role-chips flat">
              {sys.roles.map((r) => {
                const on = step.audience?.roles?.includes(r);
                return (
                  <button
                    type="button"
                    key={r}
                    className={`chip${on ? " on" : ""}`}
                    onClick={() =>
                      set({
                        ...step,
                        audience: {
                          ...step.audience,
                          roles: on
                            ? step.audience!.roles!.filter((x) => x !== r)
                            : [...(step.audience?.roles ?? []), r],
                        },
                      })
                    }
                  >
                    {r}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      );
    }
    case "capability": {
      const cap = catalog?.capabilities.find((c) => c.capability === step.capability);
      return (
        <div className="stack tight">
          <div className="row-fields">
            <select
              value={step.capability}
              onChange={(e) => set({ ...step, capability: e.target.value, system: "" })}
              aria-label="Capability"
            >
              <option value="">Choose a capability…</option>
              {catalog?.capabilities.map((c) => (
                <option key={c.capability} value={c.capability}>
                  {c.title} ({c.capability})
                </option>
              ))}
            </select>
            <select
              value={step.system}
              onChange={(e) => set({ ...step, system: e.target.value })}
              aria-label="System"
              disabled={!cap}
            >
              <option value="">from…</option>
              {cap?.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <KeyValues
            value={step.params ?? {}}
            onChange={(params) => set({ ...step, params })}
            keyHint="parameter"
          />
        </div>
      );
    }
    case "tool": {
      const tool = catalog?.tools.find((t) => t.name === step.tool);
      return (
        <div className="stack tight">
          <select
            value={step.tool}
            onChange={(e) => set({ ...step, tool: e.target.value })}
            aria-label="Tool"
          >
            <option value="">Choose a tool…</option>
            {catalog?.tools.map((t) => (
              <option key={t.name} value={t.name}>
                {t.system}: {t.name.split("__")[1]}
              </option>
            ))}
          </select>
          {tool?.description && <div className="faint small">{tool.description}</div>}
          <KeyValues
            value={step.arguments ?? {}}
            onChange={(args) => set({ ...step, arguments: args })}
            keyHint="argument"
          />
        </div>
      );
    }
    case "code":
      return (
        <textarea
          className="code"
          rows={Math.min(16, Math.max(5, step.code.split("\n").length + 1))}
          spellCheck={false}
          value={step.code}
          onChange={(e) => set({ ...step, code: e.target.value })}
          aria-label="Code"
        />
      );
  }
}

function AddStep({ onAdd }: { onAdd: (t: Step["type"]) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="connector">
      <span className="line" />
      {open ? (
        <div className="add-menu">
          {(Object.keys(STEP_META) as Step["type"][]).map((t) => (
            <button
              type="button"
              key={t}
              onClick={() => {
                onAdd(t);
                setOpen(false);
              }}
            >
              <span className="step-icon">{STEP_META[t].icon}</span> {STEP_META[t].label}
            </button>
          ))}
          <button type="button" className="link-button" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className="add-dot" onClick={() => setOpen(true)} aria-label="Add a step here">
          +
        </button>
      )}
    </div>
  );
}

const TEMPLATE: Automation = {
  name: "",
  enabled: true,
  trigger: { type: "event", event: "" },
  steps: [{ type: "notify", title: "{{event.type}} from {{event.source}}", severity: "info" }],
};

export function AutomationEditor({ id }: { id: string }) {
  const isNew = id === "new";
  const { data: catalog } = useLoad(() => api.get<Catalog>("/api/admin/automations-catalog"));
  const { data, error, reload } = useLoad(
    () =>
      isNew
        ? Promise.resolve({ automation: TEMPLATE, runs: [] as Run[] })
        : api.get<{ automation: Automation; runs: Run[] }>(`/api/admin/automations/${id}`),
    [id],
  );
  const [draft, setDraft] = useState<Automation | null>(null);
  const [sample, setSample] = useState('{\n  "data": {}\n}');
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [lastTest, setLastTest] = useState<{ status: string; log: LogEntry[] } | null>(null);
  const act = useAction();
  useEffect(() => {
    if (data) setDraft((d) => d ?? data.automation);
  }, [data]);
  if (!draft) return <ErrorBox error={error} />;

  const setStep = (i: number, s: Step) =>
    setDraft({ ...draft, steps: draft.steps.map((x, j) => (j === i ? s : x)) });
  const insert = (i: number, t: Step["type"]) =>
    setDraft({ ...draft, steps: [...draft.steps.slice(0, i), newStep(t), ...draft.steps.slice(i)] });
  const move = (i: number, d: number) => {
    const steps = [...draft.steps];
    [steps[i], steps[i + d]] = [steps[i + d]!, steps[i]!];
    setDraft({ ...draft, steps });
  };
  const body = { name: draft.name, enabled: draft.enabled, trigger: draft.trigger, steps: draft.steps };
  const save = () =>
    act.run(
      async () => {
        if (isNew) {
          const r = await api.post<{ id: string }>("/api/admin/automations", body);
          navigate(`/admin/automations/${r.id}`);
        } else {
          await api.put(`/api/admin/automations/${id}`, body);
          await reload();
        }
      },
      isNew ? "Automation created" : "Automation saved",
    );
  const test = () =>
    act.run(
      async () => {
        if (!isNew) await api.put(`/api/admin/automations/${id}`, body);
        const ev =
          draft.trigger.type === "event"
            ? { type: draft.trigger.event, source: draft.trigger.source, ...(JSON.parse(sample) as object) }
            : undefined;
        const r = await api.post<{ status: string; log: LogEntry[] }>(
          `/api/admin/automations/${id}/run`,
          ev ? { event: ev } : {},
        );
        setLastTest(r);
        await reload();
        return r.status;
      },
      (status): ToastArgs => [
        `Run ${status === "ok" ? "finished" : status}`,
        { kind: status === "ok" ? "ok" : "error", detail: "The log is below." },
      ],
    );
  const remove = () =>
    window.confirm(`Delete "${draft.name}"?`) &&
    void act.run(async () => {
      await api.del(`/api/admin/automations/${id}`);
      navigate("/admin/automations");
    }, `Deleted "${draft.name}"`);
  const t = draft.trigger;
  // What the editor knows of the data: the last "Run now", else the latest run, else the sample event.
  const known = lastTest?.log ?? data?.runs[0]?.log;
  let sampleEvent: unknown;
  try {
    sampleEvent =
      t.type === "event"
        ? { type: t.event, source: t.source ?? "", ...(JSON.parse(sample) as object) }
        : null;
  } catch {
    sampleEvent = undefined;
  }
  const outputs = draft.steps.map(
    (_, i) => known?.find((l) => l.step === i && l.status !== "failed")?.output,
  );
  const runContext: RunContext | null =
    known || sampleEvent
      ? {
          event: known?.find((l) => l.type === "trigger")?.output ?? sampleEvent ?? null,
          steps: outputs,
          automation: { name: draft.name },
          now: new Date().toISOString(),
        }
      : null;
  const sources = catalog?.events.filter((e) => t.type === "event" && e.type === t.event) ?? [];

  return (
    <>
      <PageHead title={isNew ? "New automation" : draft.name || "Automation"} sub={triggerText(t)} />
      <ErrorBox error={error ?? act.error} />
      <div className="toolbar">
        <input
          className="name-input"
          placeholder="Name, such as Tell security about critical CVEs"
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          aria-label="Automation name"
        />
        <label className="switch-label">
          <span className="switch">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
            />
            <span />
          </span>
          On
        </label>
        <button className="primary" onClick={() => void save()} disabled={act.busy}>
          Save
        </button>
        {!isNew && (
          <button className="danger" onClick={remove} disabled={act.busy}>
            Delete
          </button>
        )}
      </div>
      <RunContextProvider value={runContext}>
        <div className="flow-layout">
          <div className="flow">
            <div className="flow-card trigger">
              <div className="flow-head">
                <span className="step-icon">⚡</span> Trigger
              </div>
              <div className="row-fields">
                <select
                  value={t.type}
                  aria-label="Trigger"
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      trigger:
                        e.target.value === "event"
                          ? { type: "event", event: "" }
                          : e.target.value === "schedule"
                            ? { type: "schedule", minutes: 60 }
                            : { type: "manual" },
                    })
                  }
                >
                  <option value="event">When an event happens</option>
                  <option value="schedule">On a schedule</option>
                  <option value="manual">Only when run by hand</option>
                </select>
                {t.type === "event" && (
                  <>
                    <select
                      value={t.event}
                      onChange={(e) =>
                        setDraft({ ...draft, trigger: { type: "event", event: e.target.value } })
                      }
                      aria-label="Event"
                    >
                      <option value="">Choose an event…</option>
                      {[...new Set(catalog?.events.map((e) => e.type))].map((type) => (
                        <option key={type}>{type}</option>
                      ))}
                    </select>
                    {sources.length > 1 && (
                      <select
                        value={t.source ?? ""}
                        onChange={(e) =>
                          setDraft({ ...draft, trigger: { ...t, source: e.target.value || undefined } })
                        }
                        aria-label="From"
                      >
                        <option value="">from any system</option>
                        {sources.map((s) => (
                          <option key={s.source} value={s.source}>
                            from {s.sourceName}
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                )}
                {t.type === "schedule" && (
                  <select
                    value={t.minutes}
                    onChange={(e) =>
                      setDraft({ ...draft, trigger: { type: "schedule", minutes: Number(e.target.value) } })
                    }
                    aria-label="How often"
                  >
                    {[5, 15, 30, 60, 360, 720, 1440, 10080].map((m) => (
                      <option key={m} value={m}>
                        {m < 60
                          ? `every ${m} minutes`
                          : m < 1440
                            ? `every ${m / 60} hours`
                            : m === 1440
                              ? "every day"
                              : "every week"}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {t.type === "event" ? (
                <DataOut
                  title="Event data"
                  path="event"
                  value={runContext?.event ?? undefined}
                  empty="Run it once, or give a sample event, to see the event's data here."
                />
              ) : (
                <DataOut title="Run data" path="automation" value={{ name: draft.name }} empty="" />
              )}
            </div>
            {draft.steps.map((s, i) => (
              <Fragment key={i}>
                <AddStep onAdd={(type) => insert(i, type)} />
                <div className={`flow-card ${s.type}`}>
                  <div className="flow-head">
                    <span className="step-icon">{STEP_META[s.type].icon}</span> {STEP_META[s.type].label}
                    <span className="faint small">step {i}</span>
                    <span className="flow-actions">
                      <button
                        type="button"
                        className="link-button"
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                        aria-label="Move up"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        disabled={i === draft.steps.length - 1}
                        onClick={() => move(i, 1)}
                        aria-label="Move down"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_, j) => j !== i) })}
                        aria-label="Remove step"
                      >
                        ✕
                      </button>
                    </span>
                  </div>
                  <StepFields step={s} set={(x) => setStep(i, x)} catalog={catalog ?? undefined} />
                  {known?.find((l) => l.step === i) && (
                    <LogLine entry={known.find((l) => l.step === i)!} brief />
                  )}
                  <DataOut
                    title={`Output of step ${i}`}
                    path={`steps.${i}`}
                    value={outputs[i]}
                    empty="Run it to see what this step gives; then drag its values into later steps."
                  />
                </div>
              </Fragment>
            ))}
            <AddStep onAdd={(type) => insert(draft.steps.length, type)} />
          </div>
          <aside className="flow-side">
            <div className="panel">
              <h2>Using data</h2>
              <p className="faint small">
                Each card shows the data it gives, from the last run. Hover a value to see it; drag it into
                any field of a later step, or onto a list of parameters to add it. Under each field you see
                what it will become.
              </p>
              <p className="faint small">
                Typing works too: <code>{"{{event.data.…}}"}</code>, <code>{"{{steps.0.…}}"}</code>,{" "}
                <code>{"{{now}}"}</code>. A field that is only one placeholder keeps the value as it is (a
                list stays a list).
              </p>
            </div>
            {!isNew && (
              <div className="panel">
                <h2>Try it</h2>
                {t.type === "event" && (
                  <>
                    <p className="faint small">A sample event to run with. Saving happens first.</p>
                    <textarea
                      className="code"
                      rows={5}
                      value={sample}
                      onChange={(e) => setSample(e.target.value)}
                      aria-label="Sample event"
                    />
                  </>
                )}
                <button onClick={() => void test()} disabled={act.busy}>
                  Run now
                </button>
                {lastTest && (
                  <p>
                    <span className={`badge ${RUN_BADGE[lastTest.status]}`}>{lastTest.status}</span>{" "}
                    <span className="faint small">each step's result is shown under it</span>
                  </p>
                )}
              </div>
            )}
            {!isNew && (
              <div className="panel flush">
                <h2 className="pad">Runs</h2>
                {!data?.runs.length && <p className="muted empty">Not run yet.</p>}
                {data?.runs.map((r) => (
                  <div key={r.id} className="run">
                    <button className="run-head" onClick={() => setOpenRun(openRun === r.id ? null : r.id)}>
                      <span className={`badge ${RUN_BADGE[r.status]}`}>{r.status}</span>
                      <span className="grow">{r.trigger}</span>
                      <span className="faint small">{when(r.startedAt)}</span>
                    </button>
                    {openRun === r.id && (
                      <div className="run-log">
                        {r.log.map((l, i) => (
                          <LogLine key={i} entry={l} />
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </aside>
        </div>
      </RunContextProvider>
    </>
  );
}

function LogLine({ entry, brief }: { entry: LogEntry; brief?: boolean }) {
  const output = brief || entry.output === undefined ? "" : JSON.stringify(entry.output);
  return (
    <div className={`log-line ${entry.status}`}>
      <strong>
        {entry.step >= 0 ? `Step ${entry.step}` : entry.type === "trigger" ? "Trigger" : "Limit"}:{" "}
        {entry.status}
      </strong>
      {entry.ms !== undefined && <span className="faint"> · {entry.ms} ms</span>}
      {entry.error && <div className="log-error">{entry.error}</div>}
      {output && (
        <code className="log-output">{output.length > 400 ? `${output.slice(0, 400)}…` : output}</code>
      )}
    </div>
  );
}
