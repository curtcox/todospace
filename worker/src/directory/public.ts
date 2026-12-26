// The pages of public organizations (PLAN §2.5): each a copy its organization's object made, which visitors
// read here, so that none of them ever reaches the object.
import { PUBLIC_PAGE, parseJson, type PublicPage, type ReplyOf, type Visibility } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { stored } from "../stored.ts";
import { PAYER } from "./organizations.ts";

/** SQL: whether anyone may see an organization (o). */
const SHOWN = `(o.visibility = '${"public" satisfies Visibility}' AND o.deleted_at IS NULL)`;

/** What an organization's object asks before it does what nobody called for: who pays, if anyone, and whether everyone may see it. */
export async function standingOf(db: D1Database, organization: string): Promise<{ payer: string | null; shown: boolean }> {
  const row = await db.prepare(`SELECT ${PAYER}, ${SHOWN} AS shown FROM organizations o WHERE o.id = ?`).bind(organization).first<{ payer: string | null; shown: number }>();
  return { payer: row?.payer ?? null, shown: row?.shown === 1 };
}

/** Keep the page, if the organization is public still: in one statement, so that one made private meanwhile keeps none. */
export async function keepPage(db: D1Database, organization: string, page: PublicPage, now: number): Promise<void> {
  await db
    .prepare(`INSERT INTO public_pages (organization, made_at, page_json) SELECT o.id, ?2, ?3 FROM organizations o WHERE o.id = ?1 AND ${SHOWN} ON CONFLICT (organization) DO UPDATE SET made_at = excluded.made_at, page_json = excluded.page_json`)
    .bind(organization, now, JSON.stringify(page))
    .run();
}

/** The statement that forgets it. */
export const forgetPage = (db: D1Database, organization: string): D1PreparedStatement => db.prepare("DELETE FROM public_pages WHERE organization = ?").bind(organization);

/** The page as a visitor sees it. There is none to see while nobody pays for it, and why is not said. */
export async function publicPage(db: D1Database, organization: string): Promise<ReplyOf<"get_public_page">> {
  const row = await db.prepare(`SELECT o.name, p.page_json, ${PAYER} FROM organizations o LEFT JOIN public_pages p ON p.organization = o.id WHERE o.id = ? AND ${SHOWN}`).bind(organization).first<{ name: string; page_json: string | null; payer: string | null }>();
  if (row === null || row.payer === null) throw new ApiError("not_found", `no public organization ${organization}`);
  return { id: organization, name: row.name, page: row.page_json === null ? null : stored(PUBLIC_PAGE, parseJson(row.page_json), `the page of ${organization}`) };
}
