// Invitations in the directory (PLAN §7): each lets one person in, on its terms.
import { INVITATION_CODE, ROLES, rolesGive, type OrganizationView, type ReplyOf } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import type { Write } from "../idempotency.ts";
import { newId, randomDigits } from "../ids.ts";
import { iso } from "../time.ts";
import { recorded, type Change } from "./record.ts";
import { MEMBER_ROLES, toTerms, fromTerms, holdsRole, type TermsRow, type Terms } from "./terms.ts";
import { toView, type Joiner, type OrgRow } from "./organizations.ts";
import { standingIn } from "./members.ts";

/** The roles whose holders may invite. */
const INVITERS = ROLES.filter((r) => rolesGive([r], "admin:members"));

/**
 * SQL: whether an invitation (i) is open, binding the time. Whoever made it, as a member or through
 * an agent of theirs, must still be one who may invite: else someone removed could let themselves back in.
 */
const IS_OPEN = `i.accepted_by IS NULL AND i.expires_at > ? AND EXISTS (SELECT 1 FROM memberships m WHERE m.organization = i.organization
  AND (m.principal = i.created_by OR m.principal || '/' = substr(i.created_by, 1, length(m.principal) + 1)) AND (${INVITERS.map((r) => holdsRole(MEMBER_ROLES, r)).join(" OR ")}))`;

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
    .prepare(`SELECT o.id, o.name, o.visibility, i.roles, i.queues, i.capabilities, o.created_at, i.id AS invitation FROM invitations i JOIN organizations o ON o.id = i.organization WHERE i.code_hash = ? AND o.deleted_at IS NULL AND ${IS_OPEN}`)
    .bind(hash, now)
    .first<OrgRow & { invitation: string }>();
  if (offered === null) throw unknown();
  if ((await standingIn(db, offered.id, who.id))?.terms != null) {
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
