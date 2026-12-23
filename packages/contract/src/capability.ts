import { z } from "zod";
import { VERSIONED_NAME_PATTERN } from "./names.js";

/** A JSON Schema (2020-12) document. Kept as plain data: it is checked with a JSON Schema validator. */
export type JsonSchema = { [key: string]: unknown };

const jsonSchema = z.record(z.string(), z.unknown());

/** A file in the capability registry (`packages/contract/capabilities/<name>.json`). */
export const capabilityDefinitionSchema = z.strictObject({
  $schema: z.string().optional(),
  name: z.string().regex(VERSIONED_NAME_PATTERN),
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(2000),
  status: z.enum(["draft", "stable", "deprecated"]),
  /** Who usually provides it: systems, Atrium itself, or both. */
  providedBy: z.enum(["systems", "atrium", "both"]),
  method: z.enum(["GET", "POST"]),
  /** The OAuth scope a caller's token must carry, unless the provider's manifest names another. */
  scope: z.string().regex(/^[a-z][a-z0-9:._-]{0,63}$/),
  /** Parameters: `{name}` placeholders in the provider's href, everything else is sent as query parameters. */
  params: jsonSchema.optional(),
  /** The JSON request body of a POST capability. */
  body: jsonSchema.optional(),
  response: z.strictObject({
    contentType: z.string().min(1),
    schema: jsonSchema,
  }),
});

export type CapabilityDefinition = Omit<
  z.infer<typeof capabilityDefinitionSchema>,
  "params" | "body" | "response"
> & {
  params?: JsonSchema;
  body?: JsonSchema;
  response: { contentType: string; schema: JsonSchema };
};

export interface CapabilityRegistry {
  get(name: string): CapabilityDefinition | undefined;
  list(): readonly CapabilityDefinition[];
}

export function createRegistry(definitions: readonly CapabilityDefinition[]): CapabilityRegistry {
  const byName = new Map(definitions.map((d) => [d.name, d]));
  return { get: (name) => byName.get(name), list: () => definitions };
}

/** The names of a capability's parameters, and which are required. */
export function capabilityParams(def: CapabilityDefinition): { all: string[]; required: string[] } {
  const props = (def.params?.properties ?? {}) as Record<string, unknown>;
  const required = Array.isArray(def.params?.required) ? (def.params.required as string[]) : [];
  return { all: Object.keys(props), required };
}
