import { SCOPES, isPerQueue, organizationResource, queueResource, type PrincipalKind, type Scope } from "@todospace/spec";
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
  /** What it allows only if its issuer agrees each time: uses are counted, or approved by someone (PLAN §7). */
  online: Grants;
  /** The credential presented, for audit (a DBA credential id, or `localdev`). */
  credentialId: string;
  /** Throws once the credential no longer holds (expired, revoked, signed out): for calls that outlast their start. */
  recheck: () => Promise<void>;
  /** Has the credential's issuer, or for a browser its sign-in, stand for this use. Throws when it does not; step_up_required when it may yet. */
  confirm: (use: Use) => Promise<void>;
}

/** One use of a credential that takes more than holding it. */
interface Use {
  scope: Scope;
  /** What it is used on; null for a use on no organization. */
  resource: string | null;
  /** The call, whole: an approval is for this call and no other. */
  request: string;
  /** Whether someone must have approved it just now. */
  approved: boolean;
  /** Asks the credential's issuer, which costs, for whoever is to pay. */
  charged: <T>(ask: () => Promise<T>) => Promise<T>;
}

const DBA_PREFIX = "dba:";
/** A DBA account, as organizations know it. */
export const dbaMember = (account: string): string => DBA_PREFIX + account;
/** The DBA account organizations know by this id; null for any other member. */
export const dbaAccount = (member: string): string | null => (member.startsWith(DBA_PREFIX) ? member.slice(DBA_PREFIX.length) : null);

/** Whether the credential holds the scope, if only somewhere: reachIn says where. */
export const holds = (p: Principal, scope: Scope): boolean => p.grants.has(scope) || p.online.has(scope);

/** The scopes the credential holds, and those among them its issuer decides at each use. */
export const scopesHeld = (p: Principal): { all: Scope[]; online: Scope[] } => ({ all: SCOPES.filter((s) => holds(p, s)), online: SCOPES.filter((s) => p.online.has(s) && !p.grants.has(s)) });
/** The resources a scope is held on, whoever decides it. */
export const resourcesHeld = (p: Principal, scope: Scope): string[] => [...new Set([...(p.grants.get(scope) ?? []), ...(p.online.get(scope) ?? [])])];

/** Whether any of the credential's scopes reaches the organization. */
export const reachesAny = (p: Principal, organization: string): boolean => scopesHeld(p).all.some((scope) => reachIn(p, organization, scope) !== null);

/** How far a scope reaches in an organization: the queues it is limited to there. */
export interface Reach {
  queues: QueueLimit;
  /** Whether that is for the credential's issuer to decide at each use. */
  online: boolean;
}

/**
 * How far the credential's scope reaches in an organization, or null when it does not reach it at
 * all. What it allows by itself comes first: its issuer is asked only where that reaches nothing.
 */
export function reachIn(p: Principal, organization: string, scope: Scope): Reach | null {
  for (const online of [false, true]) {
    const reach = reachOf((online ? p.online : p.grants).get(scope) ?? [], organization, scope);
    if (reach !== null) return { ...reach, online };
  }
  return null;
}

/**
 * The resource to name when the issuer decides a use of the scope here, in the queue if one is
 * known: the widest it is held on. Null when that is several queues, since it decides one at a time.
 */
export function resourceAsked(p: Principal, organization: string, scope: Scope, queue: string | null): string | null {
  // A grant for the queue itself may ask for an approval where a wider one does not.
  if (queue !== null && (p.online.get(scope) ?? []).some((x) => covers(x, queueResource(organization, queue)))) return queueResource(organization, queue);
  const patterns = resourcesHeld(p, scope);
  const whole = organizationResource(organization);
  for (const resource of [whole, `${whole}/*`]) if (patterns.some((x) => covers(x, resource))) return resource;
  if (queue !== null) return queueResource(organization, queue);
  const queues = reachIn(p, organization, scope)?.queues ?? ["*"];
  return queues.length === 1 && queues[0] !== undefined ? queueResource(organization, queues[0]) : null;
}

/** The queues some patterns reach in an organization. `org:<organization>`, alone or with `/*`, is all of it. */
function reachOf(patterns: readonly string[], organization: string, scope: Scope): { queues: QueueLimit } | null {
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
