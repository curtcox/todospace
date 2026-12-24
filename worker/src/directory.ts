// The directory (PLAN §6.1, §7): organizations, memberships and invitations, in D1. The only SQL on
// these tables (eslint: todospace/table-owner). The runner asks it whether a caller belongs to the
// organization an operation names, and with which roles; the directory's operations
// (worker/src/ops/directory.ts) call the rest.
import { DAY_MS, DELETED_KEPT_DAYS, INVITATION_CODE, MEMBER_CHANGE, ROLES, capabilitiesOf, capabilitySignature, isPrincipalKind, isRecord, parseJson, qualify, rolesGive, type DeletedOrganization, type DirectoryEventType, type Member, type MemberChange, type Operation, type OrganizationView, type PrincipalKind, type ReplyOf, type Role } from "@todospace/spec";
import { reachIn, reachesAny, resourcesHeld, scopesHeld, type Principal } from "./auth/principal.ts";
import { ApiError } from "./errors.ts";
import { sha256Hex } from "./hash.ts";
import type { Write } from "./idempotency.ts";
import { newId, randomDigits } from "./ids.ts";
import type { WorkLimits } from "./analysis/capabilities.ts";
import { bothAllow } from "./analysis/queues.ts";
import { pageOf } from "./page.ts";
import { EVENT_COLUMNS, stored } from "./stored.ts";
import { iso } from "./time.ts";

/** Who joins, as a membership keeps them: their member id, kind and name. */
export type Joiner = Pick<Principal, "id" | "kind" | "displayName">;

/** Who makes a change, from which credential, and when: for the record of it. */
export interface Change {
  /** The principal's id. */
  by: string;
  credential: string;
  now: number;
}

/** The change a call is making. */
export const changeOf = ({ principal, now }: { principal: Principal; now: number }): Change => ({ by: principal.id, credential: principal.credentialId, now });

/**
 * The record of a change (PLAN §11). It goes last in the change's transaction, and is written only
 * if the statement before it changed something, so there is one for each change made and no other.
 */
const recorded = (db: D1Database, { by, credential, now }: Change, organization: string, type: DirectoryEventType, subject: string, data: Record<string, unknown> = {}): D1PreparedStatement =>
  db
    .prepare("INSERT INTO directory_events (organization, at, actor, credential, type, subject, data_json) SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0")
    .bind(organization, now, by, credential, type, subject, JSON.stringify(data));

/** Roles as the tables keep them: sorted and comma-joined. */
const joinRoles = (roles: readonly Role[]): string => [...new Set(roles)].sort().join(",");
const splitRoles = (text: string): Role[] => text.split(",").flatMap((r) => ROLES.filter((known) => known === r));

/** Queues as the tables keep them: sorted and comma-joined, or null for every queue. */
const joinQueues = (queues: readonly string[] | null): string | null => (queues === null ? null : [...new Set(queues)].sort().join(","));
const splitQueues = (text: string | null): string[] | null => (text === null ? null : text.split(","));

/** Capabilities as the tables keep them: their signature, or null for any. */
const joinCapabilities = (names: readonly string[] | null): string | null => (names === null ? null : capabilitySignature(names));
const splitCapabilities = (text: string | null): string[] | null => (text === null ? null : capabilitiesOf(text));

/** What a membership gives, and an invitation passes on, as the tables keep it. */
interface TermsRow {
  roles: string;
  queues: string | null;
  capabilities: string | null;
}
export type Terms = Pick<Member, "roles" | "queues" | "capabilities">;
const toTerms = (r: TermsRow): Terms => ({ roles: splitRoles(r.roles), queues: splitQueues(r.queues), capabilities: splitCapabilities(r.capabilities) });
const fromTerms = (t: Terms): TermsRow => ({ roles: joinRoles(t.roles), queues: joinQueues(t.queues), capabilities: joinCapabilities(t.capabilities) });

/** The role an organization must always have someone in. */
const OWNER = "owner" satisfies Role;
/** SQL: whether a kept roles column includes a role. */
const holdsRole = (column: string, role: Role) => `(',' || ${column} || ',') LIKE '%,${role},%'`;
const holdsOwner = (column: string) => holdsRole(column, OWNER);
/** The roles whose holders may invite. */
const INVITERS = ROLES.filter((r) => rolesGive([r], "admin:members"));
/** SQL, binding organization and principal: whether someone else in the organization is an owner. */
const ANOTHER_OWNER = `EXISTS (SELECT 1 FROM memberships o WHERE o.organization = ? AND o.principal <> ? AND ${holdsOwner("o.roles")})`;

/** How long a deleted organization is kept. */
const KEPT_MS = DELETED_KEPT_DAYS * DAY_MS;
/** When an organization deleted then is erased. */
export const erasedAt = (deletedAt: number): number => deletedAt + KEPT_MS;
/** SQL: who pays for an organization (o). Nobody does for one that was deleted, until it is brought back. */
const PAYER = "CASE WHEN o.deleted_at IS NULL THEN o.payer END AS payer";

/** What a principal may do in an organization, who pays there, and when it was deleted if it was; or null when it is not a member (or there is no such organization). */
async function membership(db: D1Database, organization: string, principal: string): Promise<(Terms & { payer: string | null; deletedAt: number | null }) | null> {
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
    throw new ApiError("forbidden", `your roles in ${organization} (${roles.join(", ")}) do not give ${qualify(scope)}`, { reason: "role_lacks_scope", scope: qualify(scope), roles });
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

/** How many organizations a member has made. */
export const countMadeBy = async (db: D1Database, member: string): Promise<number> =>
  (await db.prepare("SELECT COUNT(*) AS n FROM organizations WHERE created_by = ?").bind(member).first<{ n: number }>())?.n ?? 0;

/** Make an organization with its first owner, who pays for it if their credential may say so, in one transaction. The id is new unless given (tests). */
export async function createOrganization(db: D1Database, write: Write, owner: Joiner & { pays: boolean }, name: string, change: Change, id = newId("organization", change.now)): Promise<OrganizationView> {
  const { now } = change;
  const view: OrganizationView = { id, name, roles: [OWNER], queues: null, capabilities: null, created_at: iso(now) };
  const statements = [
    db.prepare("INSERT INTO organizations (id, name, created_by, created_at, payer) VALUES (?, ?, ?, ?, ?)").bind(id, name, owner.id, now, owner.pays ? owner.id : null),
    db.prepare("INSERT INTO memberships (organization, principal, roles, display_name, kind, joined_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, owner.id, joinRoles([OWNER]), owner.displayName, owner.kind, now),
    recorded(db, change, id, "organization.created", owner.id, { name }),
  ];
  await write(statements, view);
  return view;
}

type OrgRow = TermsRow & { id: string; name: string; created_at: number };
const toView = (r: OrgRow): OrganizationView => ({ id: r.id, name: r.name, ...toTerms(r), created_at: iso(r.created_at) });

type DeletedRow = OrgRow & { deleted_at: number; deleted_by: string };
const toDeleted = ({ id, name, deleted_at, deleted_by }: Pick<DeletedRow, "id" | "name" | "deleted_at" | "deleted_by">): DeletedOrganization => ({ id, name, deleted_at: iso(deleted_at), deleted_by, erased_at: iso(erasedAt(deleted_at)) });

/** What a principal belongs to, oldest first. */
async function belongings<R extends OrgRow>(db: D1Database, principal: string, which: string): Promise<R[]> {
  const { results } = await db
    .prepare(`SELECT o.id, o.name, m.roles, m.queues, m.capabilities, o.created_at, o.deleted_at, o.deleted_by FROM memberships m JOIN organizations o ON o.id = m.organization WHERE m.principal = ? AND ${which} ORDER BY o.created_at, o.id`)
    .bind(principal)
    .all<R>();
  return results;
}

/** The organizations a principal belongs to, oldest first. */
export const myOrganizations = async (db: D1Database, principal: string): Promise<OrganizationView[]> => (await belongings(db, principal, "o.deleted_at IS NULL")).map(toView);

/** Call an organization something else. Answers it as the member making the change sees it. */
export async function renameOrganization(db: D1Database, write: Write, organization: string, member: string, name: string, change: Change): Promise<OrganizationView> {
  const was = (await myOrganizations(db, member)).find((o) => o.id === organization);
  if (was === undefined) throw new ApiError("not_a_member", `${member} is not a member of ${organization}`, { organization });
  const renamed = { ...was, name };
  await write([db.prepare("UPDATE organizations SET name = ? WHERE id = ?").bind(name, organization), recorded(db, change, organization, "organization.renamed", organization, { name })], renamed);
  return renamed;
}

/** Whether a caller's credential is not limited away from an organization of theirs. */
const mayHearOf = (p: Principal, organization: string): boolean => scopesHeld(p).all.length === 0 || reachesAny(p, organization);

/** The organizations a caller may be shown. */
export const organizationsOf = async (db: D1Database, p: Principal): Promise<OrganizationView[]> => (await myOrganizations(db, p.member)).filter((o) => mayHearOf(p, o.id));
/** Those they own that were deleted, and are not yet erased. */
export const deletedOf = async (db: D1Database, p: Principal): Promise<DeletedOrganization[]> =>
  (await belongings<DeletedRow>(db, p.member, `o.deleted_at IS NOT NULL AND ${holdsOwner("m.roles")}`)).filter((o) => mayHearOf(p, o.id)).map(toDeleted);

/** What the directory says of an organization's deletion; null when there is no such organization. */
const deletionOf = (db: D1Database, organization: string) =>
  db.prepare("SELECT id, name, deleted_at, deleted_by FROM organizations WHERE id = ?").bind(organization).first<{ id: string; name: string; deleted_at: number | null; deleted_by: string | null }>();

/** Check that an organization is there to delete, and is the one meant. */
export async function requireNamed(db: D1Database, organization: string, name: string): Promise<void> {
  const row = await deletionOf(db, organization);
  if (row === null || row.deleted_at !== null) throw new ApiError("conflict", `${organization} is deleted already`, { reason: "already_deleted" });
  if (row.name !== name) throw new ApiError("conflict", `${organization} is not called ${name}: give the name of the one to delete`, { reason: "wrong_name" });
}

/** Delete an organization. Its rows stay until its object has them erased (eraseDeleted). */
export async function deleteOrganization(db: D1Database, write: Write, organization: string, name: string, change: Change): Promise<DeletedOrganization> {
  const { now, by } = change;
  const deleted = toDeleted({ id: organization, name, deleted_at: now, deleted_by: by });
  const mark = db.prepare("UPDATE organizations SET deleted_at = ?, deleted_by = ? WHERE id = ? AND name = ? AND deleted_at IS NULL").bind(now, by, organization, name);
  if (!(await write([mark, recorded(db, change, organization, "organization.deleted", organization)], deleted))) throw new ApiError("conflict", `${organization} was deleted or renamed just now`, { reason: "already_deleted" });
  return deleted;
}

/** Bring one back, as the member doing it then sees it. Refused once it is due to be erased, so that none is brought back in part. */
export async function restoreOrganization(db: D1Database, write: Write, organization: string, member: string, change: Change): Promise<OrganizationView> {
  const refused = () => new ApiError("conflict", `${organization} is not deleted, or is being erased`, { reason: "not_deleted" });
  const was = (await belongings(db, member, "o.deleted_at IS NOT NULL")).find((o) => o.id === organization);
  if (was === undefined) throw refused();
  const back = toView(was);
  const unmark = db.prepare("UPDATE organizations SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND deleted_at > ?").bind(organization, change.now - KEPT_MS);
  if (!(await write([unmark, recorded(db, change, organization, "organization.restored", organization)], back))) throw refused();
  return back;
}

/**
 * Erase all the directory has of an organization, if it was deleted long enough ago. Answers whether
 * there is none any more, and if there is, when to erase it (null: it is not deleted).
 */
export async function eraseDeleted(db: D1Database, organization: string, now: number): Promise<{ erased: boolean; at: number | null }> {
  const due = "EXISTS (SELECT 1 FROM organizations o WHERE o.id = ?1 AND o.deleted_at <= ?2)";
  await db.batch(
    [
      `DELETE FROM directory_events WHERE organization = ?1 AND ${due}`,
      `DELETE FROM invitations WHERE organization = ?1 AND ${due}`,
      `DELETE FROM memberships WHERE organization = ?1 AND ${due}`,
      "DELETE FROM organizations WHERE id = ?1 AND deleted_at <= ?2",
    ].map((sql) => db.prepare(sql).bind(organization, now - KEPT_MS)),
  );
  const left = await deletionOf(db, organization);
  return { erased: left === null, at: left?.deleted_at == null ? null : erasedAt(left.deleted_at) };
}

/**
 * SQL: whether an invitation (i) is open, binding the time. Whoever made it, as a member or through
 * an agent of theirs, must still be one who may invite: else someone removed could let themselves back in.
 */
const IS_OPEN = `i.accepted_by IS NULL AND i.expires_at > ? AND EXISTS (SELECT 1 FROM memberships m WHERE m.organization = i.organization
  AND (m.principal = i.created_by OR m.principal || '/' = substr(i.created_by, 1, length(m.principal) + 1)) AND (${INVITERS.map((r) => holdsRole("m.roles", r)).join(" OR ")}))`;

/** A new invitation code: 160 random bits. */
const newCode = (): string => INVITATION_CODE.prefix + randomDigits(INVITATION_CODE.length);

/** A single-use invitation to the organization on these terms. Only its hash is kept. */
export async function invite(db: D1Database, write: Write, organization: string, terms: Terms, expiresAt: number, change: Change): Promise<ReplyOf<"invite_member">> {
  const code = newCode();
  const { by, now } = change;
  const id = newId("invitation", now);
  const kept = fromTerms(terms);
  const made = { id, code, ...toTerms(kept), expires_at: iso(expiresAt) };
  const insert = db
    .prepare("INSERT INTO invitations (id, code_hash, organization, roles, queues, capabilities, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, await sha256Hex(code), organization, kept.roles, kept.queues, kept.capabilities, by, now, expiresAt);
  const { code: _secret, id: _subject, ...given } = made;
  await write([insert, recorded(db, change, organization, "invitation.made", id, given)], made);
  return made;
}

/**
 * Join with an invitation's code. An unknown, expired or used code is not_found, alike, so a
 * guess learns nothing. A member keeps the code unused: it may be meant for someone else.
 */
export async function accept(db: D1Database, write: Write, code: string, who: Joiner, change: Change): Promise<OrganizationView> {
  const unknown = () => new ApiError("not_found", "no such invitation, or it expired or was used", { reason: "invitation_unknown" });
  const { now } = change;
  const hash = await sha256Hex(code);
  const offered = await db
    .prepare(`SELECT o.id, o.name, i.roles, i.queues, i.capabilities, o.created_at, i.id AS invitation FROM invitations i JOIN organizations o ON o.id = i.organization WHERE i.code_hash = ? AND o.deleted_at IS NULL AND ${IS_OPEN}`)
    .bind(hash, now)
    .first<OrgRow & { invitation: string }>();
  if (offered === null) throw unknown();
  if ((await membership(db, offered.id, who.id)) !== null) {
    throw new ApiError("conflict", `you are already a member of ${offered.id}`, { reason: "already_member", organization: offered.id });
  }
  const joined = toView(offered);
  const statements = [
    db.prepare(`UPDATE invitations AS i SET accepted_by = ?, accepted_at = ? WHERE i.code_hash = ? AND ${IS_OPEN}`).bind(who.id, now, hash, now),
    // Used once: a member only if the statement before this one marked the code used.
    db
      .prepare("INSERT INTO memberships (organization, principal, roles, queues, capabilities, display_name, kind, joined_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0")
      .bind(offered.id, who.id, offered.roles, offered.queues, offered.capabilities, who.displayName, who.kind, now),
    recorded(db, change, offered.id, "member.joined", who.id, { invitation: offered.invitation, roles: joined.roles, queues: joined.queues, capabilities: joined.capabilities }),
  ];
  if (!(await write(statements, joined))) throw unknown();
  return joined;
}

/** Invitations not yet accepted that still work, oldest first. */
export async function openInvitations(db: D1Database, organization: string, now: number): Promise<ReplyOf<"list_invitations">["invitations"]> {
  const { results } = await db
    .prepare(`SELECT i.id, i.roles, i.queues, i.capabilities, i.created_by, i.created_at, i.expires_at FROM invitations i WHERE i.organization = ? AND ${IS_OPEN} ORDER BY i.created_at, i.id`)
    .bind(organization, now)
    .all<TermsRow & { id: string; created_by: string; created_at: number; expires_at: number }>();
  return results.map((r) => ({ id: r.id, ...toTerms(r), created_by: r.created_by, created_at: iso(r.created_at), expires_at: iso(r.expires_at) }));
}

/** Revoke an invitation not yet accepted: it expires now. */
export async function revokeInvitation(db: D1Database, write: Write, organization: string, id: string, change: Change): Promise<ReplyOf<"revoke_invitation">> {
  const { now } = change;
  const revoked = { revoked: id };
  const expire = db
    .prepare("UPDATE invitations SET expires_at = ? WHERE id = ? AND organization = ? AND accepted_by IS NULL AND expires_at > ?")
    .bind(now, id, organization, now);
  if (!(await write([expire, recorded(db, change, organization, "invitation.revoked", id)], revoked))) throw new ApiError("not_found", `${organization} has no open invitation ${id}`, { reason: "invitation_unknown" });
  return revoked;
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

/** Who pays for an organization now, if anyone. */
export const payerOf = async (db: D1Database, organization: string): Promise<string | null> =>
  (await db.prepare(`SELECT ${PAYER} FROM organizations o WHERE o.id = ?`).bind(organization).first<{ payer: string | null }>())?.payer ?? null;

/** Have an owner pay for the organization, or nobody. In one statement, so that one losing the role meanwhile does not end up paying. */
export async function setPayer(db: D1Database, write: Write, organization: string, payer: string | null, change: Change): Promise<ReplyOf<"start_paying">> {
  const update =
    payer === null
      ? db.prepare("UPDATE organizations SET payer = NULL WHERE id = ?").bind(organization)
      : db.prepare(`UPDATE organizations SET payer = ?2 WHERE id = ?1 AND EXISTS (SELECT 1 FROM memberships m WHERE m.organization = ?1 AND m.principal = ?2 AND ${holdsOwner("m.roles")})`).bind(organization, payer);
  const type: DirectoryEventType = payer === null ? "payer.cleared" : "payer.set";
  if (!(await write([update, recorded(db, change, organization, type, payer ?? organization)], { payer }))) throw new ApiError("forbidden", `only an ${OWNER} of ${organization} may pay for it`, { reason: "role_lacks_scope" });
  return { payer };
}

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

type EventRow = { seq: number; at: number; actor: string; credential: string; type: string; subject: string; data_json: string };

const toChange = ({ data_json, at, ...row }: EventRow): MemberChange => {
  const data = parseJson(data_json);
  return stored(MEMBER_CHANGE, { ...(isRecord(data) ? data : {}), ...row, at: iso(at) }, `directory event ${String(row.seq)}`);
};

/** The record of changes, newest first, a page at a time. */
export async function memberChanges(db: D1Database, organization: string, limit: number, before: number | null): Promise<ReplyOf<"list_member_changes">> {
  const { results } = await db
    .prepare(`SELECT ${EVENT_COLUMNS} FROM directory_events WHERE organization = ? AND seq < ? ORDER BY seq DESC LIMIT ?`)
    .bind(organization, before ?? Number.MAX_SAFE_INTEGER, limit + 1)
    .all<EventRow>();
  const { page, next } = pageOf(results, limit, (e) => e.seq);
  return { changes: page.map(toChange), next };
}

/** The same, oldest first and after a place, for an export. */
export async function changesAfter(db: D1Database, organization: string, limit: number, after: number): Promise<ReplyOf<"list_member_changes">> {
  const { results } = await db.prepare(`SELECT ${EVENT_COLUMNS} FROM directory_events WHERE organization = ? AND seq > ? ORDER BY seq LIMIT ?`).bind(organization, after, limit + 1).all<EventRow>();
  const { page, next } = pageOf(results, limit, (e) => e.seq);
  return { changes: page.map(toChange), next };
}

/** What the directory says of an organization itself. */
export async function aboutOrganization(db: D1Database, organization: string): Promise<NonNullable<ReplyOf<"export_organization">["organization"]>> {
  const row = await db.prepare("SELECT id, name, created_by, created_at, payer FROM organizations WHERE id = ?").bind(organization).first<{ id: string; name: string; created_by: string; created_at: number; payer: string | null }>();
  if (row === null) throw new ApiError("not_found", `no organization ${organization}`);
  return { ...row, created_at: iso(row.created_at) };
}

/** A kind read back from the table, which its CHECK keeps to the closed set. */
function kindOf(k: string): PrincipalKind {
  if (!isPrincipalKind(k)) throw new Error(`memberships.kind holds ${k}`);
  return k;
}
