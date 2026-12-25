// Members in the directory (PLAN §7). The runner asks it whether a caller belongs to the organization an
// operation names, and with which roles.
import { isPrincipalKind, qualify, rolesGive, type Member, type Operation, type PrincipalKind, type ReplyOf, type Role } from "@todospace/spec";
import { reachIn, resourcesHeld, type Principal } from "../auth/principal.ts";
import { ApiError } from "../errors.ts";
import type { Write } from "../idempotency.ts";
import type { WorkLimits } from "../analysis/capabilities.ts";
import { bothAllow } from "../analysis/queues.ts";
import { iso } from "../time.ts";
import { recorded, type Change } from "./record.ts";
import { ROLE_LACKS_SCOPE, joinRoles, splitRoles, joinQueues, splitQueues, joinCapabilities, splitCapabilities, toTerms, OWNER, holdsOwner, type TermsRow, type Terms } from "./terms.ts";
import { PAYER } from "./organizations.ts";
import { erasedAt } from "./deletion.ts";

/** SQL, binding organization and principal: whether someone else in the organization is an owner. */
const ANOTHER_OWNER = `EXISTS (SELECT 1 FROM memberships o WHERE o.organization = ? AND o.principal <> ? AND ${holdsOwner("o.roles")})`;

/** What a principal may do in an organization, who pays there, and when it was deleted if it was; or null when it is not a member (or there is no such organization). */
export async function membership(db: D1Database, organization: string, principal: string): Promise<(Terms & { payer: string | null; deletedAt: number | null }) | null> {
  const row = await db
    .prepare(`SELECT m.roles, m.queues, m.capabilities, ${PAYER}, o.deleted_at FROM memberships m JOIN organizations o ON o.id = m.organization WHERE m.organization = ? AND m.principal = ?`)
    .bind(organization, principal)
    .first<TermsRow & { payer: string | null; deleted_at: number | null }>();
  return row && { ...toTerms(row), payer: row.payer, deletedAt: row.deleted_at };
}

/**
 * The tenant boundary (PLAN §1, rule 4): the caller must belong to the organization, and one of its
 * roles, and their credential in this organization, must both give the scope the operation needs
 * (PLAN §7). Answers what they are limited to, the queues being those both allow, which the
 * organization's object applies to what they ask for and report, and whether both also give forOthers, the scope to act on what others reported.
 * One that was deleted is refused to its members, but for an operation that says whenDeleted.
 * online says that the credential's issuer is still to decide this use; it decides one a request, so a scope to act on what others reported counts only without.
 */
export async function requireMember(db: D1Database, organization: string, principal: Principal, { scope, forOthers, whenDeleted }: Pick<Operation, "scope" | "forOthers" | "whenDeleted">): Promise<WorkLimits & { others: boolean; online: boolean; payer: string | null }> {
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
  if (scope === null) return { queues, capabilities, others: false, online: false, payer };
  const reach = reachIn(principal, organization, scope);
  const both = reach && bothAllow(queues, reach.queues);
  if (reach === null || both?.length === 0) {
    const where = reach === null ? organization : `any of your queues in ${organization}`;
    throw new ApiError("forbidden", `this credential's ${qualify(scope)} does not reach ${where}`, { reason: "grant_limited", scope: qualify(scope), resources: resourcesHeld(principal, scope) });
  }
  return { queues: both, capabilities, others: forOthers !== undefined && rolesGive(roles, forOthers) && reachIn(principal, organization, forOthers)?.online === false, online: reach.online, payer };
}

type MemberRow = TermsRow & { principal: string; display_name: string; kind: string; joined_at: number };

const MEMBER_COLUMNS = "principal, display_name, kind, roles, queues, capabilities, joined_at";

const toMember = (m: MemberRow): Member => ({ principal: m.principal, display_name: m.display_name, kind: kindOf(m.kind), ...toTerms(m), joined_at: iso(m.joined_at) });

/** An organization's members, by when they joined. */
export async function members(db: D1Database, organization: string): Promise<Member[]> {
  const { results } = await db.prepare(`SELECT ${MEMBER_COLUMNS} FROM memberships WHERE organization = ? ORDER BY joined_at, principal`).bind(organization).all<MemberRow>();
  return results.map(toMember);
}

const noSuchMember = (organization: string, principal: string) => new ApiError("not_found", `${principal} is not a member of ${organization}`, { reason: "no_such_member" });

/** One member of an organization, who must be one. */
export async function requireMemberRow(db: D1Database, organization: string, principal: string): Promise<Member> {
  const row = await db.prepare(`SELECT ${MEMBER_COLUMNS} FROM memberships WHERE organization = ? AND principal = ?`).bind(organization, principal).first<MemberRow>();
  if (row === null) throw noSuchMember(organization, principal);
  return toMember(row);
}

/** Why a change to a member wrote nothing: there is no such member, or it would leave no owner. */
async function refuseChange(db: D1Database, organization: string, principal: string): Promise<never> {
  if ((await membership(db, organization, principal)) === null) {
    throw noSuchMember(organization, principal);
  }
  throw new ApiError("conflict", `${organization} would have no ${OWNER}: make someone else one first`, { reason: "last_owner" });
}

/** Nobody pays once they are no longer an owner: with the change that has them so, and refused when it is. */
const payerLeaves = (db: D1Database, organization: string, principal: string): D1PreparedStatement =>
  db.prepare(`UPDATE organizations SET payer = NULL WHERE id = ? AND payer = ? AND ${ANOTHER_OWNER}`).bind(organization, principal, organization, principal);

/**
 * Give a member these roles. One statement, so two owners demoting each other at once cannot
 * both succeed: the organization always keeps an owner.
 */
export async function setRoles(db: D1Database, write: Write, organization: string, principal: string, roles: readonly Role[], change: Change): Promise<Member> {
  const member: Member = { ...(await requireMemberRow(db, organization, principal)), roles: splitRoles(joinRoles(roles)) };
  const update = db
    .prepare(`UPDATE memberships SET roles = ? WHERE organization = ? AND principal = ? AND (? OR ${ANOTHER_OWNER})`)
    .bind(joinRoles(roles), organization, principal, roles.includes(OWNER) ? 1 : 0, organization, principal);
  const clear = roles.includes(OWNER) ? [] : [payerLeaves(db, organization, principal)];
  return (await write([...clear, update, recorded(db, change, organization, "member.roles_set", principal, { roles: member.roles })], member)) ? member : refuseChange(db, organization, principal);
}

/** Limit a member to these queues, or to none in particular (null: every queue). */
export async function setQueues(db: D1Database, write: Write, organization: string, principal: string, queues: readonly string[] | null, change: Change): Promise<Member> {
  const member: Member = { ...(await requireMemberRow(db, organization, principal)), queues: splitQueues(joinQueues(queues)) };
  const update = db.prepare("UPDATE memberships SET queues = ? WHERE organization = ? AND principal = ?").bind(joinQueues(queues), organization, principal);
  if (!(await write([update, recorded(db, change, organization, "member.queues_set", principal, { queues: member.queues })], member))) throw noSuchMember(organization, principal);
  return member;
}

/** Limit a member to offering these capabilities (null: any). */
export async function setCapabilities(db: D1Database, write: Write, organization: string, principal: string, capabilities: readonly string[] | null, change: Change): Promise<Member> {
  const kept = joinCapabilities(capabilities);
  const member: Member = { ...(await requireMemberRow(db, organization, principal)), capabilities: splitCapabilities(kept) };
  const update = db.prepare("UPDATE memberships SET capabilities = ? WHERE organization = ? AND principal = ?").bind(kept, organization, principal);
  if (!(await write([update, recorded(db, change, organization, "member.capabilities_set", principal, { capabilities: member.capabilities })], member))) throw noSuchMember(organization, principal);
  return member;
}

/** Remove a member, unless that would leave the organization without an owner. */
export async function removeMember(db: D1Database, write: Write, organization: string, principal: string, change: Change): Promise<ReplyOf<"remove_member">> {
  const removed = { removed: principal };
  const remove = db
    .prepare(`DELETE FROM memberships WHERE organization = ? AND principal = ? AND (NOT ${holdsOwner("roles")} OR ${ANOTHER_OWNER})`)
    .bind(organization, principal, organization, principal);
  return (await write([payerLeaves(db, organization, principal), remove, recorded(db, change, organization, "member.removed", principal)], removed)) ? removed : refuseChange(db, organization, principal);
}

/** A kind read back from the table, which its CHECK keeps to the closed set. */
function kindOf(k: string): PrincipalKind {
  if (!isPrincipalKind(k)) throw new Error(`memberships.kind holds ${k}`);
  return k;
}
