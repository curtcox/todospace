import { isPerQueue, organizationResource, queueResource, type PrincipalKind, type Scope } from "@todospace/spec";
import { covers, type QueueLimit } from "../analysis/queues.ts";

/** The scopes a credential holds, each with the resources it holds it on, as patterns (PLAN §7). */
export type Grants = ReadonlyMap<Scope, readonly string[]>;

/** The pattern for every resource. */
export const EVERYTHING = "*";
/** Scopes held on every resource. */
export const everywhere = (scopes: readonly Scope[]): Grants => new Map(scopes.map((s) => [s, [EVERYTHING]]));

/**
 * Who is calling. Grants are what the credential allows (DBA's, or LocalDev headers); the roles
 * and queues a member has in an organization narrow them further (PLAN §7).
 */
export interface Principal {
  /**
   * Who holds leases and reports work, by a stable id: `dba:<account>` for a person, whatever they
   * hold in their hands; `dba:<account>/<device>` for an agent or workload, so that several on one
   * account work apart; `local:<name>` in local mode.
   */
  id: string;
  /** Who organizations know them as: the account, for DBA. */
  member: string;
  kind: PrincipalKind;
  displayName: string;
  grants: Grants;
  /** The credential presented, for audit (a DBA credential id, or `localdev`). */
  credentialId: string;
  /** Throws once the credential no longer holds (expired, revoked, signed out): for calls that outlast their start. */
  recheck: () => Promise<void>;
}

const DBA_PREFIX = "dba:";
/** A DBA account, as organizations know it. */
export const dbaMember = (account: string): string => DBA_PREFIX + account;
/** The DBA account organizations know by this id; null for any other member. */
export const dbaAccount = (member: string): string | null => (member.startsWith(DBA_PREFIX) ? member.slice(DBA_PREFIX.length) : null);

/** Whether the credential holds the scope, if only somewhere: reachIn says where. */
export const holds = (p: Principal, scope: Scope): boolean => p.grants.has(scope);

/** Whether any of the credential's scopes reaches the organization. */
export const reachesAny = (p: Principal, organization: string): boolean => [...p.grants.keys()].some((scope) => reachIn(p, organization, scope) !== null);

/**
 * How far the credential's scope reaches in an organization: the queues it is limited to there, or
 * null when it does not reach it at all. `org:<organization>`, alone or with `/*`, is all of it.
 */
export function reachIn(p: Principal, organization: string, scope: Scope): { queues: QueueLimit } | null {
  const patterns = p.grants.get(scope) ?? [];
  const reaches = (resource: string) => patterns.some((x) => covers(x, resource));
  const whole = organizationResource(organization);
  if (reaches(whole) || reaches(`${whole}/*`)) return { queues: null };
  if (!isPerQueue(scope)) return null;
  const anyQueue = queueResource(organization, "*");
  if (reaches(anyQueue)) return { queues: null };
  const prefix = queueResource(organization, "");
  const queues = patterns.filter((x) => x.startsWith(prefix)).map((x) => x.slice(prefix.length));
  return queues.length ? { queues } : null;
}
