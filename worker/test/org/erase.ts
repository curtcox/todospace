// What an organization's object keeps of its own erasure (worker/src/org/erase.ts), looked at from outside it.
import { runInDurableObject } from "cloudflare:test";
import { OrgDb } from "../../src/org/db.ts";
import { nextErasure } from "../../src/org/erase.ts";
import { stubOfOrg } from "./funds.ts";

/** When it is to ask whether it is deleted. */
export const eraseTime = (org: string) => runInDurableObject(stubOfOrg(org), (_o, state) => nextErasure(new OrgDb(state.storage.sql)));

/** What is left in its storage: its tables, and its alarm. */
export const leftIn = (org: string) =>
  runInDurableObject(stubOfOrg(org), async (_o, state) => ({
    tables: state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*'").toArray().length,
    alarm: await state.storage.getAlarm(),
  }));

/** Have it ask now, whenever it was to. */
export async function askNow(org: string): Promise<void> {
  await runInDurableObject(stubOfOrg(org), (_o, state) => {
    state.storage.sql.exec("UPDATE organization SET erase_at = 0");
  });
}
