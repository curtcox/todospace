// Deleting an organization (PLAN §11): it is kept a while, when its owners can bring it back, and then
// all the directory has of it is erased.
import { DAY_MS, DELETED_KEPT_DAYS, type DeletedOrganization, type OrganizationView } from "@todospace/spec";
import type { Principal } from "../auth/principal.ts";
import { ApiError } from "../errors.ts";
import type { Write } from "../idempotency.ts";
import { iso } from "../time.ts";
import { recorded, type Change } from "./record.ts";
import { MEMBER_ROLES, holdsOwner } from "./terms.ts";
import { toView, belongings, mayHearOf, type OrgRow } from "./organizations.ts";

/** How long a deleted organization is kept. */
const KEPT_MS = DELETED_KEPT_DAYS * DAY_MS;

/** When an organization deleted then is erased. */
export const erasedAt = (deletedAt: number): number => deletedAt + KEPT_MS;

type DeletedRow = OrgRow & { deleted_at: number; deleted_by: string };

const toDeleted = ({ id, name, deleted_at, deleted_by }: Pick<DeletedRow, "id" | "name" | "deleted_at" | "deleted_by">): DeletedOrganization => ({ id, name, deleted_at: iso(deleted_at), deleted_by, erased_at: iso(erasedAt(deleted_at)) });

/** Those they own that were deleted, and are not yet erased. */
export const deletedOf = async (db: D1Database, p: Principal): Promise<DeletedOrganization[]> =>
  (await belongings<DeletedRow>(db, p.member, `o.deleted_at IS NOT NULL AND ${holdsOwner(MEMBER_ROLES)}`)).filter((o) => mayHearOf(p, o.id)).map(toDeleted);

/** What the directory says of an organization's deletion; null when there is no such organization. */
const deletionOf = (db: D1Database, organization: string) =>
  db.prepare("SELECT id, name, deleted_at, deleted_by FROM organizations WHERE id = ?").bind(organization).first<{ id: string; name: string; deleted_at: number | null; deleted_by: string | null }>();

/** Check that an organization is there to delete, and is the one meant. */
export async function requireNamed(db: D1Database, organization: string, name: string): Promise<void> {
  const row = await deletionOf(db, organization);
  if (row === null || row.deleted_at !== null) throw new ApiError("conflict", `${organization} is deleted already`, { reason: "already_deleted" });
  if (row.name !== name) throw new ApiError("conflict", `${organization} is not called ${name}: give the name of the one you mean`, { reason: "wrong_name" });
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
      `DELETE FROM public_pages WHERE organization = ?1 AND ${due}`,
      `DELETE FROM memberships WHERE organization = ?1 AND ${due}`,
      "DELETE FROM organizations WHERE id = ?1 AND deleted_at <= ?2",
    ].map((sql) => db.prepare(sql).bind(organization, now - KEPT_MS)),
  );
  const left = await deletionOf(db, organization);
  return { erased: left === null, at: left?.deleted_at == null ? null : erasedAt(left.deleted_at) };
}
