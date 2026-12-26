// The page of a public organization (worker/src/org/public.ts), made when a test says.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { stubOfOrg } from "./funds.ts";

/** Whether the organization has a page, and when it is to make it next. */
export const pageDue = (org: string) => runInDurableObject(stubOfOrg(org), (_o, state) => state.storage.sql.exec<{ page_on: number; page_at: number | null }>("SELECT page_on, page_at FROM organization").one());

/** Have the organization make its page now, if it is to have one. */
export async function pageMade(org: string): Promise<void> {
  await runInDurableObject(stubOfOrg(org), (_o, state) => {
    state.storage.sql.exec("UPDATE organization SET page_at = 0 WHERE page_on = 1");
  });
  await runDurableObjectAlarm(stubOfOrg(org));
}
