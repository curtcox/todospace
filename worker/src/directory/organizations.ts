// Organizations in the directory (PLAN §6.1): making and naming them, which are whose, and who pays.
import type { DirectoryEventType, OrganizationView, ReplyOf, Visibility } from "@todospace/spec";
import { reachesAny, scopesHeld, type Principal } from "../auth/principal.ts";
import { ApiError } from "../errors.ts";
import type { Write } from "../idempotency.ts";
import { newId } from "../ids.ts";
import { iso } from "../time.ts";
import { recorded, type Change } from "./record.ts";
import { MEMBER_ROLES, ROLE_LACKS_SCOPE, joinRoles, toTerms, OWNER, holdsOwner, type TermsRow } from "./terms.ts";

/** Who joins, as a membership keeps them: their member id, kind and name. */
export type Joiner = Pick<Principal, "id" | "kind" | "displayName">;

/** SQL: who pays for an organization (o). Nobody does for one that was deleted, until it is brought back. */
export const PAYER = "CASE WHEN o.deleted_at IS NULL THEN o.payer END AS payer";

/** Refused: to one who does not belong there, whether or not there is such an organization. */
export const notAMember = (member: string, organization: string): ApiError => new ApiError("not_a_member", `${member} is not a member of ${organization}`, { organization });

/** How many organizations a member has made. */
export const countMadeBy = async (db: D1Database, member: string): Promise<number> =>
  (await db.prepare("SELECT COUNT(*) AS n FROM organizations WHERE created_by = ?").bind(member).first<{ n: number }>())?.n ?? 0;

/** Make an organization with its first owner, who pays for it if their credential may say so, in one transaction. The id is new unless given (tests). */
export async function createOrganization(db: D1Database, write: Write, owner: Joiner & { pays: boolean }, name: string, change: Change, id = newId("organization", change.now)): Promise<OrganizationView> {
  const { now } = change;
  const view: OrganizationView = { id, name, visibility: "private", roles: [OWNER], queues: null, capabilities: null, created_at: iso(now) };
  const statements = [
    db.prepare("INSERT INTO organizations (id, name, created_by, created_at, payer) VALUES (?, ?, ?, ?, ?)").bind(id, name, owner.id, now, owner.pays ? owner.id : null),
    db.prepare("INSERT INTO memberships (organization, principal, roles, display_name, kind, joined_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, owner.id, joinRoles([OWNER]), owner.displayName, owner.kind, now),
    recorded(db, change, id, "organization.created", owner.id, { name }),
  ];
  await write(statements, view);
  return view;
}

export type OrgRow = TermsRow & { id: string; name: string; visibility: Visibility; created_at: number };

export const toView = (r: OrgRow): OrganizationView => ({ id: r.id, name: r.name, visibility: r.visibility, ...toTerms(r), created_at: iso(r.created_at) });

/** What a principal belongs to, oldest first. */
export async function belongings<R extends OrgRow>(db: D1Database, principal: string, which: string): Promise<R[]> {
  const { results } = await db
    .prepare(`SELECT o.id, o.name, o.visibility, m.roles, m.queues, m.capabilities, o.created_at, o.deleted_at, o.deleted_by FROM memberships m JOIN organizations o ON o.id = m.organization WHERE m.principal = ? AND ${which} ORDER BY o.created_at, o.id`)
    .bind(principal)
    .all<R>();
  return results;
}

/** The organizations a principal belongs to, oldest first. */
export const myOrganizations = async (db: D1Database, principal: string): Promise<OrganizationView[]> => (await belongings(db, principal, "o.deleted_at IS NULL")).map(toView);

/** An organization as one of its members sees it, once a change to it is made. */
async function changing(db: D1Database, write: Write, organization: string, member: string, to: Partial<Pick<OrganizationView, "name" | "visibility">>, statements: D1PreparedStatement[]): Promise<OrganizationView> {
  const was = (await myOrganizations(db, member)).find((o) => o.id === organization);
  if (was === undefined) throw notAMember(member, organization);
  const now = { ...was, ...to };
  await write(statements, now);
  return now;
}

/** Call an organization something else. Answers it as the member making the change sees it. */
export const renameOrganization = (db: D1Database, write: Write, organization: string, member: string, name: string, change: Change): Promise<OrganizationView> =>
  changing(db, write, organization, member, { name }, [db.prepare("UPDATE organizations SET name = ? WHERE id = ?").bind(name, organization), recorded(db, change, organization, "organization.renamed", organization, { name })]);

/** Say who may see an organization. forgotten: what is to go with it. */
export const setVisibility = (db: D1Database, write: Write, organization: string, member: string, visibility: Visibility, change: Change, forgotten: D1PreparedStatement[] = []): Promise<OrganizationView> =>
  changing(db, write, organization, member, { visibility }, [...forgotten, db.prepare("UPDATE organizations SET visibility = ? WHERE id = ?").bind(visibility, organization), recorded(db, change, organization, "organization.visibility_set", organization, { visibility })]);

/** Whether a caller's credential is not limited away from an organization of theirs. */
export const mayHearOf = (p: Principal, organization: string): boolean => scopesHeld(p).all.length === 0 || reachesAny(p, organization);

/** The organizations a caller may be shown. */
export const organizationsOf = async (db: D1Database, p: Principal): Promise<OrganizationView[]> => (await myOrganizations(db, p.member)).filter((o) => mayHearOf(p, o.id));

/** Who pays for an organization now, if anyone. */
export const payerOf = async (db: D1Database, organization: string): Promise<string | null> =>
  (await db.prepare(`SELECT ${PAYER} FROM organizations o WHERE o.id = ?`).bind(organization).first<{ payer: string | null }>())?.payer ?? null;

/** Have an owner pay for the organization, or nobody. In one statement, so that one losing the role meanwhile does not end up paying. */
export async function setPayer(db: D1Database, write: Write, organization: string, payer: string | null, change: Change): Promise<ReplyOf<"start_paying">> {
  const update =
    payer === null
      ? db.prepare("UPDATE organizations SET payer = NULL WHERE id = ?").bind(organization)
      : db.prepare(`UPDATE organizations SET payer = ?2 WHERE id = ?1 AND EXISTS (SELECT 1 FROM memberships m WHERE m.organization = ?1 AND m.principal = ?2 AND ${holdsOwner(MEMBER_ROLES)})`).bind(organization, payer);
  const type: DirectoryEventType = payer === null ? "payer.cleared" : "payer.set";
  if (!(await write([update, recorded(db, change, organization, type, payer ?? organization)], { payer }))) throw new ApiError("forbidden", `only an ${OWNER} of ${organization} may pay for it`, { reason: ROLE_LACKS_SCOPE });
  return { payer };
}

/** What the directory says of an organization itself. */
export async function aboutOrganization(db: D1Database, organization: string): Promise<NonNullable<ReplyOf<"export_organization">["organization"]>> {
  const row = await db.prepare("SELECT id, name, visibility, created_by, created_at, payer FROM organizations WHERE id = ?").bind(organization).first<{ id: string; name: string; visibility: Visibility; created_by: string; created_at: number; payer: string | null }>();
  if (row === null) throw new ApiError("not_found", `no organization ${organization}`);
  return { ...row, created_at: iso(row.created_at) };
}
