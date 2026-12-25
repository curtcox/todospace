// The tenant boundary (PLAN §1, rule 4): what a caller may do in an organization, and whose money it
// is done with. The runner asks for each call that names one (worker/src/run.ts), and what is answered goes with the
// call, whole, to the organization's object, which applies it.
import { qualify, rolesGive, type Operation } from "@todospace/spec";
import type { WorkLimits } from "../analysis/capabilities.ts";
import { bothAllow } from "../analysis/queues.ts";
import { reachIn, resourcesHeld, type Principal } from "../auth/principal.ts";
import { ApiError } from "../errors.ts";
import type { Payment } from "../org/db.ts";
import { iso } from "../time.ts";
import { erasedAt } from "./deletion.ts";
import { membership } from "./members.ts";
import { ROLE_LACKS_SCOPE } from "./terms.ts";

/** What a caller may do in an organization by one operation. The queues are those that both their membership and their credential allow. */
export interface Access extends WorkLimits {
  /** Whether they may act on what others reported there: they hold the operation's forOthers. */
  others: boolean;
  /** Whether the credential's issuer is still to decide this use. */
  online: boolean;
  /** Whom to charge for it. */
  payment: Payment;
}

/** Whether two let their caller do the same, whoever pays. */
export const allowsSame = (a: Access, b: Access): boolean => JSON.stringify({ ...a, payment: null }) === JSON.stringify({ ...b, payment: null });

/**
 * The caller must belong to the organization, and one of its roles, and their credential in this
 * organization, must both give the scope the operation needs (PLAN §7).
 * One that was deleted is refused to its members, but for an operation that says whenDeleted.
 * An issuer decides one use a request, so a scope to act on what others reported counts only without asking it.
 */
export async function requireAccess(db: D1Database, organization: string, principal: Principal, { scope, forOthers, whenDeleted }: Pick<Operation, "scope" | "forOthers" | "whenDeleted">): Promise<Access> {
  const member = await membership(db, organization, principal.member);
  if (member === null) throw new ApiError("not_a_member", `${principal.member} is not a member of ${organization}`, { organization });
  const { roles, queues, capabilities, payer, deletedAt } = member;
  if (deletedAt !== null && whenDeleted !== true) {
    const until = iso(erasedAt(deletedAt));
    throw new ApiError("not_found", `${organization} was deleted; an owner can bring it back until ${until}`, { reason: "organization_deleted", organization, erased_at: until });
  }
  if (scope !== null && !rolesGive(roles, scope)) {
    throw new ApiError("forbidden", `your roles in ${organization} (${roles.join(", ")}) do not give ${qualify(scope)}`, { reason: ROLE_LACKS_SCOPE, scope: qualify(scope), roles });
  }
  const payment = { payer, member: principal.member };
  if (scope === null) return { queues, capabilities, others: false, online: false, payment };
  const reach = reachIn(principal, organization, scope);
  const both = reach && bothAllow(queues, reach.queues);
  if (reach === null || both?.length === 0) {
    const where = reach === null ? organization : `any of your queues in ${organization}`;
    throw new ApiError("forbidden", `this credential's ${qualify(scope)} does not reach ${where}`, { reason: "grant_limited", scope: qualify(scope), resources: resourcesHeld(principal, scope) });
  }
  const others = forOthers !== undefined && rolesGive(roles, forOthers) && reachIn(principal, organization, forOthers)?.online === false;
  return { queues: both, capabilities, others, online: reach.online, payment };
}
