// An organization's funds (worker/src/org/spending.ts), looked at and settled from outside it.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { Env } from "../../src/env.ts";

const { ORG } = env as unknown as Env;
export const stubOfOrg = (org: string) => ORG.get(ORG.idFromName(org));

export const fundsOf = (org: string) => runInDurableObject(stubOfOrg(org), (_o, state) => state.storage.sql.exec("SELECT held, spent FROM funds").toArray());

/** Have the organization settle its funds now, as its alarm does in time. */
export async function settled(org: string): Promise<void> {
  await runInDurableObject(stubOfOrg(org), (_o, state) => {
    state.storage.sql.exec("UPDATE funds SET close_at = 0");
  });
  await runDurableObjectAlarm(stubOfOrg(org));
}
