/** Helpers for manifest values that need no schema (and so no zod): safe to use in a browser bundle. */

/** A role as the manifest gives it: an id, or an id with labels. */
export type RoleLike = string | { id: string };
/** A label: one string, or one per language. */
export type LabelLike = string | Record<string, string>;

export function roleIdOf(role: RoleLike): string {
  return typeof role === "string" ? role : role.id;
}

/** The label in the requested language, falling back to English. */
export function labelText(value: LabelLike, language = "en"): string {
  return typeof value === "string" ? value : (value[language] ?? value.en ?? Object.values(value)[0] ?? "");
}
