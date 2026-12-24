// The DBA action namespace, scopes and roles (PLAN §7). One source for these closed sets.
import { SERVICE_NAME } from "./about.ts";
import { oneOf } from "./schema.ts";

/** DBA namespace: grants name actions as `todospace:<scope>`. */
export const NAMESPACE = SERVICE_NAME;

export interface ScopeDefinition {
  name: string;
  /** What the scope allows, for the DBA action catalog (PLAN §7). */
  summary: string;
  /** Held only by the system's own scheduled jobs: no role, member or local credential gets it. */
  systemOnly?: boolean;
  /** May be granted for some queues only, as `queue:<organization>/<name>`; any other is for a whole organization. */
  perQueue?: boolean;
  /** Each use needs a fresh approval from whoever holds the credential (PLAN §7, step-up). For changes only an owner makes: no operation that only reads has one. */
  stepUp?: boolean;
}

/** Every scope, declared once with its properties (PLAN §7, action catalog). */
export const SCOPE_DEFINITIONS = [
  { name: "work:ask", summary: "Ask for work and hold its lease", perQueue: true },
  { name: "work:report", summary: "Report leased work done, decomposed or failed", perQueue: true },
  { name: "tasks:report", summary: "Report work that needs doing", perQueue: true },
  { name: "tasks:read", summary: "Read tasks, queues, views and forecasts" },
  { name: "events:read", summary: "Read an organization's events, who did what with which credential, and its workers' records" },
  { name: "alerts:ack", summary: "Acknowledge alerts" },
  { name: "members:read", summary: "Read an organization's members, open invitations and the record of changes to them" },
  { name: "admin:members", summary: "Manage members, roles and invitations", stepUp: true },
  { name: "admin:tasks", summary: "Cancel, reopen or change tasks that others reported, and say that something outside which tasks wait for has happened" },
  { name: "admin:policies", summary: "Change an organization's name and policies, and pause it", stepUp: true },
  { name: "admin:delete", summary: "Delete an organization, and bring it back", stepUp: true },
  { name: "export:read", summary: "Read everything an organization holds, to keep a copy: its work, its members, what they did and what they spent" },
  { name: "billing:read", summary: "Read what an organization has spent, on what, and its budgets" },
  { name: "admin:billing", summary: "Manage the payer, budgets and caps", stepUp: true },
  { name: "system:run", summary: "Run an organization's system: ordering, detectors and rules", systemOnly: true },
  { name: "account:read", summary: "Read the account summary DBA shows across sites" },
] as const satisfies readonly ScopeDefinition[];

export type Scope = (typeof SCOPE_DEFINITIONS)[number]["name"];
export const SCOPES: readonly Scope[] = SCOPE_DEFINITIONS.map((d) => d.name);
const SCOPE_BY_NAME: ReadonlyMap<Scope, ScopeDefinition> = new Map(SCOPE_DEFINITIONS.map((d) => [d.name, d]));

/** Scopes a person, agent or role may hold: all but the system's own. */
export const GRANTABLE_SCOPES: readonly Scope[] = SCOPES.filter((s) => SCOPE_BY_NAME.get(s)?.systemOnly !== true);

/** Roles within one organization. DBA has no organizations, so todospace keeps them (PLAN §7). */
export const ROLES = ["owner", "manager", "worker"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_SCOPES: Record<Role, readonly Scope[]> = {
  owner: GRANTABLE_SCOPES,
  manager: ["tasks:read", "events:read", "alerts:ack", "account:read"],
  worker: ["work:ask", "work:report", "tasks:report", "tasks:read", "account:read"],
};

/** Whether any of these roles gives the scope. */
export const rolesGive = (roles: readonly Role[], scope: Scope): boolean => roles.some((r) => ROLE_SCOPES[r].includes(scope));

/** What kind of thing a principal is (PLAN §2.1). */
export const PRINCIPAL_KINDS = ["human", "agent", "workload"] as const;
export type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

/** What the directory's record of changes holds (PLAN §11): what was done to an organization, its members and its invitations. */
export const DIRECTORY_EVENT_TYPES = ["organization.created", "organization.renamed", "organization.deleted", "organization.restored", "invitation.made", "invitation.revoked", "member.joined", "member.roles_set", "member.queues_set", "member.capabilities_set", "member.removed", "payer.set", "payer.cleared"] as const;
export type DirectoryEventType = (typeof DIRECTORY_EVENT_TYPES)[number];

/** Who events name for what no caller did: a lease expiring, a credential revoked. */
export const SYSTEM_ACTOR = "system";

export const isPrincipalKind = oneOf(PRINCIPAL_KINDS);
export const isScope = oneOf(SCOPES);
export const isSystemOnly = (scope: Scope): boolean => SCOPE_BY_NAME.get(scope)?.systemOnly === true;
export const isStepUp = (scope: Scope): boolean => SCOPE_BY_NAME.get(scope)?.stepUp === true;
export const isPerQueue = (scope: Scope): boolean => SCOPE_BY_NAME.get(scope)?.perQueue === true;
/** The resources a DBA grant may name (PLAN §7): an organization, or a queue in one. Either may end in "*". */
export const organizationResource = (organization: string): string => `org:${organization}`;
export const queueResource = (organization: string, queue: string): string => `queue:${organization}/${queue}`;
export const qualify = (scope: Scope): string => `${NAMESPACE}:${scope}`;
