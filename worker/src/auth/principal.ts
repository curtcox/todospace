import type { PrincipalKind, Scope } from "@todospace/spec";

/**
 * Who is calling. Scopes are what the credential allows (a DBA grant, or LocalDev headers);
 * the roles a member holds in an organization narrow them further (PLAN §7).
 */
export interface Principal {
  /** Stable id: `dba:<account>` for DBA, `local:<name>` in local mode. */
  id: string;
  kind: PrincipalKind;
  displayName: string;
  scopes: ReadonlySet<Scope>;
  /** The credential presented, for audit (a DBA credential id, or `localdev`). */
  credentialId: string;
}

export const holds = (p: Principal, scope: Scope): boolean => p.scopes.has(scope);
