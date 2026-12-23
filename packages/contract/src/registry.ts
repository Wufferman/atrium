import { createRegistry } from "./capability.js";
import { capabilityDefinitions } from "./registry.generated.js";

/** The capability registry shipped with this version of the contract. */
export const registry = createRegistry(capabilityDefinitions);
