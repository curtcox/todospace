// The tenant boundary (PLAN §1, rule 4): what a caller may do in an organization, and whose money it
// is done with. The runner asks for each call that names one (worker/src/run.ts), and what is answered goes with the
// call, whole, to the organization's object, which applies it.
import { qualify, rolesGive, type Operation, type PaymentReason, type Scope } from "@todospace/spec";
import type { WorkLimits } from "../analysis/capabilities.ts";
import { bothAllow } from "../analysis/queues.ts";
import { reachIn, resourcesHeld, type Principal } from "../auth/principal.ts";
import { namespaceOf, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import type { Payment } from "../org/db.ts";
import { iso } from "../time.ts";
import { erasedAt } from "./deletion.ts";
import { standingIn } from "./members.ts";
import { notAMember } from "./organizations.ts";
import { ROLE_LACKS_SCOPE, type Terms } from "./terms.ts";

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

/** What someone who is no member may do in a public organization is what operations say (outsiders): in every queue, by no role. */
const OUTSIDER: Terms = { roles: [], queues: null, capabilities: null };

/**
 * The caller must belong to the organization, and one of its roles, and their credential in this
 * organization, must both give the scope the operation needs (PLAN §7). In a public organization
 * anyone may call an operation that is open to outsiders, as far as their credential goes, and pays for it themselves (PLAN §2.5).
 * One that was deleted is refused to its members, but for an operation that says whenDeleted.
 * An issuer decides one use a request, so a scope to act on what others reported counts only without asking it.
 */
export async function requireAccess(env: Env, organization: string, principal: Principal, { scope, forOthers, whenDeleted, outsiders }: Pick<Operation, "scope" | "forOthers" | "whenDeleted" | "outsiders">): Promise<Access> {
  const { member } = principal;
  const asked = await standingIn(env.DB, organization, member);
  const isPublic = asked?.visibility === "public" && asked.deletedAt === null;
  const outsider = asked?.terms === null;
  // One that is not public is not told apart from one that does not exist.
  if (asked === null || (outsider && !isPublic)) throw notAMember(member, organization);
  if (outsider && outsiders === undefined) throw new ApiError("not_a_member", `anyone may report work to ${organization}, but this is for its members, and ${member} is not one`, { reason: "for_members", organization });
  const { roles, queues, capabilities } = asked.terms ?? OUTSIDER;
  const { payer, deletedAt } = asked;
  // What is reported is kept at the organization's cost.
  if (outsider && outsiders === "report" && payer === null) throw new ApiError("payment_required", `nobody pays for ${organization}, so it takes no reports`, { reason: "no_payer" satisfies PaymentReason });
  if (deletedAt !== null && whenDeleted !== true) {
    const until = iso(erasedAt(deletedAt));
    throw new ApiError("not_found", `${organization} was deleted; an owner can bring it back until ${until}`, { reason: "organization_deleted", organization, erased_at: until });
  }
  if (!outsider && scope !== null && !rolesGive(roles, scope)) {
    throw new ApiError("forbidden", `your roles in ${organization} (${roles.join(", ")}) do not give ${qualify(scope, namespaceOf(env))}`, { reason: ROLE_LACKS_SCOPE, scope: qualify(scope, namespaceOf(env)), roles });
  }
  const payment: Payment = outsider ? { payer: member, member, outsider } : { payer, member };
  if (scope === null) return { queues, capabilities, others: false, online: false, payment };
  const reach = reachIn(principal, organization, scope);
  const both = reach && bothAllow(queues, reach.queues);
  if (reach === null || both?.length === 0) {
    const where = reach === null ? organization : `any of your queues in ${organization}`;
    throw new ApiError("forbidden", `this credential's ${qualify(scope, namespaceOf(env))} does not reach ${where}`, { reason: "grant_limited", scope: qualify(scope, namespaceOf(env)), resources: resourcesHeld(principal, scope) });
  }
  const others = forOthers !== undefined && rolesGive(roles, forOthers) && reachIn(principal, organization, forOthers)?.online === false;
  return { queues: both, capabilities, others, online: reach.online, payment };
}

const READS = "tasks:read" satisfies Scope;

/** Those of these organizations whose tasks the caller may read, as a member, with this credential and without asking its issuer. */
export async function readableTo(env: Env, principal: Principal, organizations: readonly string[]): Promise<string[]> {
  const readable = await Promise.all(
    organizations.map(async (organization) => {
      try {
        return !(await requireAccess(env, organization, principal, { scope: READS })).online;
      } catch (e) {
        if (e instanceof ApiError && e.status < 500) return false;
        throw e;
      }
    }),
  );
  return organizations.filter((_, i) => readable[i]);
}

/** Whether a member may still read an organization's tasks, whatever credential they come with. */
export async function memberReads(db: D1Database, organization: string, member: string): Promise<boolean> {
  const asked = await standingIn(db, organization, member);
  return asked !== null && asked.deletedAt === null && asked.terms !== null && rolesGive(asked.terms.roles, READS);
}
