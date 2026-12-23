import type { CheckReport, Status } from "./check.js";

const SYMBOL: Record<Status, string> = { pass: "✓", warn: "!", fail: "✗", skip: "-" };
const COLOR: Record<Status, string> = { pass: "32", warn: "33", fail: "31", skip: "90" };

export function formatReport(report: CheckReport, color = false): string {
  const paint = (code: string, s: string) => (color ? `\u001b[${code}m${s}\u001b[0m` : s);
  const out: string[] = [];
  const who = report.system
    ? `${report.system.name} (${report.system.id} ${report.system.version})`
    : report.target;
  out.push(`Checking ${who}`, `  ${paint("90", report.manifestUrl)}`, "");
  for (const r of report.results) {
    out.push(`  ${paint(COLOR[r.status], SYMBOL[r.status])} ${r.title}`);
    for (const line of (r.detail ?? "").split("\n").filter(Boolean)) out.push(`      ${paint("90", line)}`);
    if (r.fix && (r.status === "fail" || r.status === "warn")) out.push(`      fix: ${r.fix}`);
  }
  const s = report.summary;
  const parts = [`${s.pass} passed`, `${s.warn} warning${s.warn === 1 ? "" : "s"}`, `${s.fail} failed`];
  if (s.skip) parts.push(`${s.skip} skipped`);
  out.push("", paint(report.ok ? "32" : "31", `${report.ok ? "OK" : "FAILED"}: ${parts.join(", ")}`));
  return out.join("\n");
}
