// An organization's funds (worker/src/org/money/funds.ts), looked at and settled from outside it.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { DAY_MS } from "@todospace/spec";
import type { Env } from "../../src/env.ts";

const { ORG } = env as unknown as Env;
export const stubOfOrg = (org: string) => ORG.get(ORG.idFromName(org));

/** The purse of the payer in tests of the tables alone. */
export const ANA = { payer: "ana", outsider: false };

export const fundsOf = (org: string) => runInDurableObject(stubOfOrg(org), (_o, state) => state.storage.sql.exec("SELECT held, spent FROM funds").toArray());

/** Have the organization settle its funds now, as its alarm does in time. */
export async function settled(org: string): Promise<void> {
  await runInDurableObject(stubOfOrg(org), (_o, state) => {
    state.storage.sql.exec("UPDATE funds SET close_at = 0");
  });
  await runDurableObjectAlarm(stubOfOrg(org));
}

/** Have the organization work out what it keeps, as if so many days had passed since it last did. */
export async function daysKept(org: string, days: number): Promise<void> {
  await runInDurableObject(stubOfOrg(org), (_o, state) => {
    state.storage.sql.exec("UPDATE organization SET rent_from = rent_from - ?", days * DAY_MS);
  });
  await runDurableObjectAlarm(stubOfOrg(org));
}

export const owedBy = (org: string) => runInDurableObject(stubOfOrg(org), (_o, state) => state.storage.sql.exec("SELECT sku, units FROM owed").toArray());
