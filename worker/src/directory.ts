// The directory (PLAN §6.1, §7): organizations, memberships and invitations, in D1. The only SQL on
// these tables (eslint: todospace/table-owner). The runner asks it whether a caller belongs to the
// organization an operation names, and with which roles; the directory's operations
// (worker/src/ops/directory.ts) call the rest.
import { INVITATION_CODE, ROLES, ROLE_SCOPES, isPrincipalKind, qualify, type Member, type OrganizationView, type PrincipalKind, type ReplyOf, type Role, type Scope } from "@todospace/spec";
import type { Principal } from "./auth/principal.ts";
import { ApiError } from "./errors.ts";
import { sha256Hex } from "./hash.ts";
import { newId, randomDigits } from "./ids.ts";

/** Who joins: the parts of a principal a membership keeps. */
export type Joiner = Pick<Principal, "id" | "kind" | "displayName">;

const iso = (ms: number) => new Date(ms).toISOString();

/** Roles as the tables keep them: sorted and comma-joined. */
const joinRoles = (roles: readonly Role[]): string => [...new Set(roles)].sort().join(",");
const splitRoles = (text: string): Role[] => text.split(",").flatMap((r) => ROLES.filter((known) => known === r));

/** The role an organization must always have someone in. */
const OWNER = "owner" satisfies Role;
/** SQL: whether a kept roles column includes the owner role. */
const holdsOwner = (column: string) => `(',' || ${column} || ',') LIKE '%,${OWNER},%'`;
/** SQL, binding organization and principal: whether someone else in the organization is an owner. */
const ANOTHER_OWNER = `EXISTS (SELECT 1 FROM memberships o WHERE o.organization = ? AND o.principal <> ? AND ${holdsOwner("o.roles")})`;

/** The roles a principal holds in an organization, or null when it is not a member (or there is no such organization). */
async function rolesIn(db: D1Database, organization: string, principal: string): Promise<Role[] | null> {
  const row = await db.prepare("SELECT roles FROM memberships WHERE organization = ? AND principal = ?").bind(organization, principal).first<{ roles: string }>();
  return row ? splitRoles(row.roles) : null;
}

/**
 * The tenant boundary (PLAN §1, rule 4): the caller must belong to the organization, and one of its
 * roles must give the scope the operation needs (PLAN §7: the credential's scopes, which the runner
 * has checked, intersected with the member's roles).
 */
export async function requireMember(db: D1Database, organization: string, principal: Principal, scope: Scope | null): Promise<void> {
  const roles = await rolesIn(db, organization, principal.id);
  if (roles === null) throw new ApiError("not_a_member", `${principal.id} is not a member of ${organization}`, { organization });
  if (scope !== null && !roles.some((r) => ROLE_SCOPES[r].includes(scope))) {
    throw new ApiError("forbidden", `your roles in ${organization} (${roles.join(", ")}) do not give ${qualify(scope)}`, { reason: "role_lacks_scope", scope: qualify(scope), roles });
  }
}

/** Add a member, or give an existing one these roles. */
export async function addMember(db: D1Database, organization: string, who: Joiner, roles: readonly Role[], now: number): Promise<void> {
  await db
    .prepare("INSERT OR REPLACE INTO memberships (organization, principal, roles, display_name, kind, joined_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(organization, who.id, joinRoles(roles), who.displayName, who.kind, now)
    .run();
}

/** Make an organization with its first owner, in one transaction. The id is new unless given (tests). */
export async function createOrganization(db: D1Database, owner: Joiner, name: string, now: number, id = newId("organization", now)): Promise<OrganizationView> {
  await db.batch([
    db.prepare("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, ?, ?, ?)").bind(id, name, owner.id, now),
    db.prepare("INSERT INTO memberships (organization, principal, roles, display_name, kind, joined_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, owner.id, joinRoles([OWNER]), owner.displayName, owner.kind, now),
  ]);
  return { id, name, roles: [OWNER], created_at: iso(now) };
}

type OrgRow = { id: string; name: string; roles: string; created_at: number };
const toView = (r: OrgRow): OrganizationView => ({ id: r.id, name: r.name, roles: splitRoles(r.roles), created_at: iso(r.created_at) });

/** The organizations a principal belongs to, oldest first. */
export async function myOrganizations(db: D1Database, principal: string): Promise<OrganizationView[]> {
  const { results } = await db
    .prepare("SELECT o.id, o.name, m.roles, o.created_at FROM memberships m JOIN organizations o ON o.id = m.organization WHERE m.principal = ? ORDER BY o.created_at, o.id")
    .bind(principal)
    .all<OrgRow>();
  return results.map(toView);
}

/** A new invitation code: 160 random bits. */
const newCode = (): string => INVITATION_CODE.prefix + randomDigits(INVITATION_CODE.length);

/** A single-use invitation to the organization with these roles. Only its hash is kept. */
export async function invite(db: D1Database, organization: string, by: string, roles: readonly Role[], expiresAt: number, now: number): Promise<ReplyOf<"invite_member">> {
  const code = newCode();
  const id = newId("invitation", now);
  await db
    .prepare("INSERT INTO invitations (id, code_hash, organization, roles, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, await sha256Hex(code), organization, joinRoles(roles), by, now, expiresAt)
    .run();
  return { id, code, roles: splitRoles(joinRoles(roles)), expires_at: iso(expiresAt) };
}

/**
 * Join with an invitation's code. An unknown, expired or used code is not_found, alike, so a
 * guess learns nothing. A member keeps the code unused: it may be meant for someone else.
 */
export async function accept(db: D1Database, code: string, who: Joiner, now: number): Promise<OrganizationView> {
  const hash = await sha256Hex(code);
  const invitation = await db
    .prepare("SELECT organization FROM invitations WHERE code_hash = ? AND accepted_by IS NULL AND expires_at > ?")
    .bind(hash, now)
    .first<{ organization: string }>();
  if (!invitation) throw new ApiError("not_found", "no such invitation, or it expired or was used", { reason: "invitation_unknown" });
  if ((await rolesIn(db, invitation.organization, who.id)) !== null) {
    throw new ApiError("conflict", `you are already a member of ${invitation.organization}`, { reason: "already_member", organization: invitation.organization });
  }
  // Used once: the membership is written only if this call is the one that marked the code used.
  const [used] = await db.batch([
    db.prepare("UPDATE invitations SET accepted_by = ?, accepted_at = ? WHERE code_hash = ? AND accepted_by IS NULL AND expires_at > ?").bind(who.id, now, hash, now),
    db
      .prepare("INSERT INTO memberships (organization, principal, roles, display_name, kind, joined_at) SELECT organization, ?, roles, ?, ?, ? FROM invitations WHERE code_hash = ? AND accepted_by = ? AND accepted_at = ?")
      .bind(who.id, who.displayName, who.kind, now, hash, who.id, now),
  ]);
  if (!used?.meta.changes) throw new ApiError("not_found", "no such invitation, or it expired or was used", { reason: "invitation_unknown" });
  const row = await db
    .prepare("SELECT o.id, o.name, m.roles, o.created_at FROM memberships m JOIN organizations o ON o.id = m.organization WHERE m.organization = ? AND m.principal = ?")
    .bind(invitation.organization, who.id)
    .first<OrgRow>();
  if (!row) throw new Error(`accepted an invitation to ${invitation.organization}, which has no row`);
  return toView(row);
}

/** Invitations not yet accepted that still work, oldest first. */
export async function openInvitations(db: D1Database, organization: string, now: number): Promise<ReplyOf<"list_invitations">["invitations"]> {
  const { results } = await db
    .prepare("SELECT id, roles, created_by, created_at, expires_at FROM invitations WHERE organization = ? AND accepted_by IS NULL AND expires_at > ? ORDER BY created_at, id")
    .bind(organization, now)
    .all<{ id: string; roles: string; created_by: string; created_at: number; expires_at: number }>();
  return results.map((r) => ({ id: r.id, roles: splitRoles(r.roles), created_by: r.created_by, created_at: iso(r.created_at), expires_at: iso(r.expires_at) }));
}

/** Revoke an invitation not yet accepted: it expires now. */
export async function revokeInvitation(db: D1Database, organization: string, id: string, now: number): Promise<void> {
  const r = await db
    .prepare("UPDATE invitations SET expires_at = ? WHERE id = ? AND organization = ? AND accepted_by IS NULL AND expires_at > ?")
    .bind(now, id, organization, now)
    .run();
  if (!r.meta.changes) throw new ApiError("not_found", `${organization} has no open invitation ${id}`, { reason: "invitation_unknown" });
}

type MemberRow = { principal: string; display_name: string; kind: string; roles: string; joined_at: number };
const MEMBER_COLUMNS = "principal, display_name, kind, roles, joined_at";
const toMember = (m: MemberRow): Member => ({ principal: m.principal, display_name: m.display_name, kind: kindOf(m.kind), roles: splitRoles(m.roles), joined_at: iso(m.joined_at) });

/** An organization's members, by when they joined. */
export async function members(db: D1Database, organization: string): Promise<Member[]> {
  const { results } = await db.prepare(`SELECT ${MEMBER_COLUMNS} FROM memberships WHERE organization = ? ORDER BY joined_at, principal`).bind(organization).all<MemberRow>();
  return results.map(toMember);
}

/** Why a change to a member wrote nothing: there is no such member, or it would leave no owner. */
async function refuseChange(db: D1Database, organization: string, principal: string): Promise<never> {
  if ((await rolesIn(db, organization, principal)) === null) {
    throw new ApiError("not_found", `${principal} is not a member of ${organization}`, { reason: "no_such_member" });
  }
  throw new ApiError("conflict", `${organization} would have no ${OWNER}: make someone else one first`, { reason: "last_owner" });
}

/**
 * Give a member these roles. One statement, so two owners demoting each other at once cannot
 * both succeed: the organization always keeps an owner.
 */
export async function setRoles(db: D1Database, organization: string, principal: string, roles: readonly Role[]): Promise<Member> {
  const r = await db
    .prepare(`UPDATE memberships SET roles = ? WHERE organization = ? AND principal = ? AND (? OR ${ANOTHER_OWNER})`)
    .bind(joinRoles(roles), organization, principal, roles.includes(OWNER) ? 1 : 0, organization, principal)
    .run();
  if (!r.meta.changes) return refuseChange(db, organization, principal);
  const row = await db.prepare(`SELECT ${MEMBER_COLUMNS} FROM memberships WHERE organization = ? AND principal = ?`).bind(organization, principal).first<MemberRow>();
  if (!row) throw new Error(`set the roles of ${principal} in ${organization}, who has no row`);
  return toMember(row);
}

/** Remove a member, unless that would leave the organization without an owner. */
export async function removeMember(db: D1Database, organization: string, principal: string): Promise<void> {
  const r = await db
    .prepare(`DELETE FROM memberships WHERE organization = ? AND principal = ? AND (NOT ${holdsOwner("roles")} OR ${ANOTHER_OWNER})`)
    .bind(organization, principal, organization, principal)
    .run();
  if (!r.meta.changes) await refuseChange(db, organization, principal);
}

/** A kind read back from the table, which its CHECK keeps to the closed set. */
function kindOf(k: string): PrincipalKind {
  if (!isPrincipalKind(k)) throw new Error(`memberships.kind holds ${k}`);
  return k;
}
