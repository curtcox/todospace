// What a membership gives and an invitation passes on, roles, queues and capabilities, as the
// directory's tables keep them.
import { ROLES, capabilitiesOf, capabilitySignature, type Member, type Role } from "@todospace/spec";

/** Roles as the tables keep them: sorted and comma-joined. */
export const joinRoles = (roles: readonly Role[]): string => [...new Set(roles)].sort().join(",");

export const splitRoles = (text: string): Role[] => text.split(",").flatMap((r) => ROLES.filter((known) => known === r));

/** Queues as the tables keep them: sorted and comma-joined, or null for every queue. */
export const joinQueues = (queues: readonly string[] | null): string | null => (queues === null ? null : [...new Set(queues)].sort().join(","));

export const splitQueues = (text: string | null): string[] | null => (text === null ? null : text.split(","));

/** Capabilities as the tables keep them: their signature, or null for any. */
export const joinCapabilities = (names: readonly string[] | null): string | null => (names === null ? null : capabilitySignature(names));

export const splitCapabilities = (text: string | null): string[] | null => (text === null ? null : capabilitiesOf(text));

/** What a membership gives, and an invitation passes on, as the tables keep it. */
export interface TermsRow {
  roles: string;
  queues: string | null;
  capabilities: string | null;
}

export type Terms = Pick<Member, "roles" | "queues" | "capabilities">;

export const toTerms = (r: TermsRow): Terms => ({ roles: splitRoles(r.roles), queues: splitQueues(r.queues), capabilities: splitCapabilities(r.capabilities) });

export const fromTerms = (t: Terms): TermsRow => ({ roles: joinRoles(t.roles), queues: joinQueues(t.queues), capabilities: joinCapabilities(t.capabilities) });

/** The role an organization must always have someone in. */
export const OWNER = "owner" satisfies Role;

/** The reason a caller's roles are not enough. */
export const ROLE_LACKS_SCOPE = "role_lacks_scope";
/** SQL: whether a kept roles column includes a role. */
export const holdsRole = (column: string, role: Role) => `(',' || ${column} || ',') LIKE '%,${role},%'`;

/** That column of memberships, as m. */
export const MEMBER_ROLES = "m.roles";
export const holdsOwner = (column: string) => holdsRole(column, OWNER);
