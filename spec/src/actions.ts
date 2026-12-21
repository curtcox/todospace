// The DBA action namespace, scopes and roles (PLAN §7). One source for these closed sets.

/** DBA namespace: grants name actions as `todospace:<scope>`. */
export const NAMESPACE = "todospace";

export const SCOPES = [
  "work:ask",
  "work:report",
  "tasks:report",
  "tasks:read",
  "alerts:ack",
  "admin:members",
  "admin:policies",
  "admin:billing",
  "system:run",
  "account:read",
] as const;
export type Scope = (typeof SCOPES)[number];

/** Roles within one organization. DBA has no organizations, so todospace keeps them (PLAN §7). */
export const ROLES = ["owner", "manager", "worker"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_SCOPES: Record<Role, readonly Scope[]> = {
  owner: SCOPES.filter((s) => s !== "system:run"),
  manager: ["tasks:read", "alerts:ack", "account:read"],
  worker: ["work:ask", "work:report", "tasks:report", "tasks:read", "account:read"],
};

/** What kind of thing a principal is (PLAN §2.1). */
export const PRINCIPAL_KINDS = ["human", "agent", "workload"] as const;
export type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

export const isScope = (x: string): x is Scope => (SCOPES as readonly string[]).includes(x);
export const qualify = (scope: Scope): string => `${NAMESPACE}:${scope}`;
