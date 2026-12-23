import type { CategoryDiff, Issue, Manifest } from "@atrium/contract";

export interface User {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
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
  baseUrl: string;
  manifestUrl: string;
  status: "pending" | "active" | "disabled";
  registeredVia: "admin" | "token";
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
