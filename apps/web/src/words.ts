/** Technical names in words: what a system may do, and what happened in it. */
import type { CategoryDiff, GrantCategory } from "@atrium/contract";
import type { IconName } from "./icons.js";

/** `fathom.cve.matched@1` → "cve matched": without the system's id and the version. */
export const eventWords = (type: string): string => {
  const parts = type.replace(/@\d+$/, "").split(".");
  return (parts.length > 1 ? parts.slice(1) : parts)
    .join(" ")
    .replace(/[-_]/g, " ")
    .replace(/\b(cve|sbom|api)\b/g, (w) => w.toUpperCase());
};
/** The system an event comes from: the first part of its name. */
export const eventSource = (type: string): string => type.split(".")[0] ?? "";

const list = (items: string[], and = "and", max = 6): string => {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  if (rest) return `${shown.join(", ")} and ${rest} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} ${and} ${shown.at(-1)}` : (shown[0] ?? "");
};

/** The shared capabilities, by what they let Atrium or another system do. */
const PROVIDES: Record<string, string> = {
  "search@1": "Can be searched from Atrium",
  "attention@1": "Shows what needs attention on people's home page",
  "audit@1": "Shares its audit log with Atrium",
  "uptime.status@1": "Tells other systems which services are up",
  "inventory.services@1": "Tells other systems which services run where",
  "inventory.sbom@1": "Tells other systems which components are in use",
  "incident.create@1": "Lets other systems record incidents in it",
};
const REQUIRES: Record<string, string> = {
  "uptime.status@1": "Sees which services are up",
  "inventory.services@1": "Sees which services run where",
  "inventory.sbom@1": "Sees which components are in use",
  "incident.create@1": "Records incidents in other systems",
};

export function inWords(diff: CategoryDiff[]): { icon: IconName; text: string }[] {
  const of = (c: GrantCategory) => {
    const d = diff.find((x) => x.category === c);
    return d ? [...d.added, ...d.unchanged] : [];
  };
  const out: { icon: IconName; text: string }[] = [];
  const add = (icon: IconName, text: string) => out.push({ icon, text });
  const known = (
    c: "provides" | "requires",
    words: Record<string, string>,
    icon: IconName,
    other: string,
  ) => {
    const items = of(c);
    for (const i of items) if (words[i.key]) add(icon, words[i.key]!);
    const rest = items.filter((i) => !words[i.key]).map((i) => eventWords(i.key));
    if (rest.length) add(icon, `${other}: ${list(rest)}`);
  };

  const pages = of("pages");
  if (pages.length) {
    const names = pages.map((p) => p.text.replace(/ \(\/[^)]*\)/, ""));
    add(
      "sidebar",
      `Adds ${pages.length === 1 ? "a page" : `${pages.length} pages`} to the menu: ${list(names)}`,
    );
  }
  for (const e of of("embedding"))
    add("open", e.key === "iframe" ? "Its pages open inside Atrium" : "Its pages open in a new tab");
  if (of("signIn").length) add("account", "Lets people sign in with their Atrium account");
  const roles = of("roles").map((r) => r.text);
  if (roles.length)
    add(
      "people",
      `People can be ${list(
        roles.map((r) => r.replace(/[-_]/g, " ")),
        "or",
      )} in it`,
    );
  known("provides", PROVIDES, "search", "Answers other systems' questions about");
  known("requires", REQUIRES, "systems", "Asks other systems about");
  const sends = of("emits").map((e) => eventWords(e.key));
  if (sends.length) add("events", `Tells other systems about: ${list(sends)}`);
  const hears = of("subscribes").map((e) => `${eventWords(e.key)} (${eventSource(e.key)})`);
  if (hears.length) add("bell", `Is told about: ${list(hears)}`);
  // An address may change without anything else changing: that is worth a line of its own.
  if (of("mcp").length) add("automations", "Offers its tools to AI assistants");
  if (of("eventsEndpoint").length && !hears.length) add("bell", "Receives events at a new address");
  return out;
}
