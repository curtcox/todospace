import type { PrincipalKind, Scope } from "@todospace/spec";

/**
 * Who is calling. Scopes are what the credential allows (a DBA grant, or LocalDev headers);
 * the roles a member holds in an organization narrow them further (PLAN §7).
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
  scopes: ReadonlySet<Scope>;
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

export const holds = (p: Principal, scope: Scope): boolean => p.scopes.has(scope);
