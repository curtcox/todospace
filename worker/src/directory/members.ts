// Members in the directory (PLAN §7): who belongs to an organization, and on what terms. What that lets a
// caller do is access.ts.
import { isPrincipalKind, type Member, type PrincipalKind, type ReplyOf, type Role, type Visibility } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import type { Write } from "../idempotency.ts";
import { iso } from "../time.ts";
import { recorded, type Change } from "./record.ts";
import { joinRoles, splitRoles, joinQueues, splitQueues, joinCapabilities, splitCapabilities, toTerms, OWNER, holdsOwner, type TermsRow, type Terms } from "./terms.ts";
import { PAYER } from "./organizations.ts";

/** SQL, binding organization and principal: whether someone else in the organization is an owner. */
const ANOTHER_OWNER = `EXISTS (SELECT 1 FROM memberships o WHERE o.organization = ? AND o.principal <> ? AND ${holdsOwner("o.roles")})`;

/** An organization, as the check on a call to it finds it. */
export interface Asked {
  /** What the caller's membership gives; null for someone who is no member. */
  terms: Terms | null;
  visibility: Visibility;
  payer: string | null;
  /** When it was deleted, if it was. */
  deletedAt: number | null;
}

/** An organization and a principal's place in it, or null when there is no such organization. */
export async function standingIn(db: D1Database, organization: string, principal: string): Promise<Asked | null> {
  const row = await db
    .prepare(`SELECT m.roles, m.queues, m.capabilities, o.visibility, ${PAYER}, o.deleted_at FROM organizations o LEFT JOIN memberships m ON m.organization = o.id AND m.principal = ?2 WHERE o.id = ?1`)
    .bind(organization, principal)
    .first<Omit<TermsRow, "roles"> & { roles: string | null; visibility: Visibility; payer: string | null; deleted_at: number | null }>();
  if (row === null) return null;
  const { roles, visibility, payer, deleted_at } = row;
  return { terms: roles === null ? null : toTerms({ ...row, roles }), visibility, payer, deletedAt: deleted_at };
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
  await requireMemberRow(db, organization, principal);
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
