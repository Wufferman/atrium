# M7a: Automations

Status: **Done**

Added at the user's request: no-code flows in the spirit of Node-RED or n8n, plus code, but built only from what
Atrium offers, so they work with every system without code for any of them.

## Delivered

- **Triggers:** an event a system emits (optionally only from one system), a schedule (every 5 minutes to every
  week), or only by hand.
- **Steps**, in order:
  - _Only continue if_: compare a value (equals, contains, greater, less, has a value, is empty); a false check stops
    the run as "stopped", not failed.
  - _Notify people_: administrators, people with roles in a system, or named people.
  - _Call a capability_: any registry capability from a chosen provider, with Atrium's own token.
  - _Run a system's tool_: an MCP tool through the gateway, as the person who last saved the automation, so it can do
    only what they may.
  - _Code_: JavaScript that reads `input` (the event and earlier steps) and returns data; `console.log` is logged.
- **Placeholders** `{{event.data.…}}`, `{{steps.N.…}}`, `{{now}}` in every text field; a field that is only a
  placeholder keeps the value's type.
- **Runs:** each run logs every step's status, time and output (last 100 runs kept). "Run now" with a sample event
  shows each step's result under it in the editor.
- **Editor:** a vertical flow of cards (trigger, then steps) with "+" between them to insert a step, reorder and
  remove; dropdowns come from what is connected (events systems emit, capabilities with providers, the editor's own
  MCP tools, systems' roles).
- **Safety:**
  - Only administrators create or change automations.
  - Code runs in a worker thread in an empty V8 context: no `require`, `process`, network, timers or eval from strings. It is stopped after 2 seconds or 64 MB.
  - An automation runs at most 60 times an hour, which stops loops where a step causes its own trigger.
  - Every change is audited, and so is every tool call (`via: automation`).
- Demo: two sample automations (critical CVE → archlens dependencies → code → notify roles → Fathom task; weekly
  landscape summary) with simulated runs.

## Deviations

- Flows are a straight line with conditions, not a free-form graph: easier to read, and enough for "when X, if Y, do
  Z". Branches can come later as a step type.
- Code steps do no I/O themselves; they shape data between steps. The steps around them do the I/O, so every external
  action stays visible in the flow and the audit log.
- `node:vm` contains mistakes, not a determined attacker; hence administrators only (documented in SECURITY.md).
