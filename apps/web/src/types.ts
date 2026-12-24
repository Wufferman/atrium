import type { CategoryDiff, Issue, Manifest } from "@atrium/contract";

export interface User {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  mustChangePassword?: boolean;
  totpEnabled?: boolean;
}

export interface Person {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  disabled: boolean;
  totpEnabled: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  roles: Record<string, string[]>;
}

export interface ShellSystem {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  iconColor?: string;
  baseUrl: string;
  embed: "iframe" | "link";
  roles: string[];
  pages: { label: string; path: string; url: string }[];
  settingsUrl?: string;
  /** Described by an administrator, not connected: it may refuse to be shown in a frame. */
  external?: true;
}

export interface Session {
  user: User | null;
  csrf?: string;
  setupRequired: boolean;
}

export interface SystemView {
  id: string;
  name: string;
  version: string;
  description?: string;
  icon?: string;
  /** An administrator's icon and colour for the system, shown instead of its own. */
  iconChoice?: { icon?: string; color?: string };
  baseUrl: string;
  manifestUrl: string;
  status: "pending" | "active" | "disabled";
  registeredVia: "admin" | "token" | "external";
  createdAt: string;
  lastCheckedAt: string;
  lastError: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  needsApproval: boolean;
  currentHash: string;
  approvedHash: string | null;
}

export interface SystemDetail extends SystemView {
  diff: CategoryDiff[];
  manifest: Manifest;
  approved: Manifest | null;
}

export interface RegistrationToken {
  id: string;
  label: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  system_id: string | null;
  last_used_at: string | null;
}

export interface AuditEvent {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  outcome: "success" | "failure";
  details: Record<string, unknown> | null;
}

export type { Issue };

export interface Delivery {
  target: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  nextAttemptAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  deliveredAt: string | null;
}

export interface EventView {
  id: string;
  system: string;
  type: string;
  subject?: string;
  time: string;
  data: unknown;
  deliveries: Delivery[];
}
