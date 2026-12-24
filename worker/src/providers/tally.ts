// tally, which keeps the money (PLAN §10, https://tally.devicebasedauth.org). Its own client, copied
// unchanged into worker/vendor/tally, meters each paying account against a lease on what they
// allowed todospace, and settles in batches. That state is one object's to keep, so the ledger an
// organization uses asks the payer's object (worker/src/durable/payer.ts).
import { SERVICE_NAME } from "@todospace/spec";
import { createMeter, type Meter, type MeterStorage } from "../../vendor/tally/index.js";
import { dbaAccount } from "../auth/principal.ts";
import type { Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { providerFetch } from "./http.ts";
import type { Ledger, Reservation } from "./types.ts";

const TALLY_ORIGIN = "https://tally.devicebasedauth.org";
const originOf = (env: Env): string => env.TALLY_ORIGIN ?? TALLY_ORIGIN;

const notSetUp = () => new ApiError("unavailable", "this instance is not set up to charge", { reason: "ledger_not_set_up" });

/** An account's meter, on its object's storage. Without the service's key nothing is paid for. */
export function meterOf(env: Env, storage: MeterStorage): Meter {
  if (!env.TALLY_KEY) throw notSetUp();
  const fetch = async (request: Request): Promise<Response> => providerFetch(env, request.url, { method: request.method, headers: request.headers, body: await request.text() });
  return createMeter({ service: SERVICE_NAME, ledger: { fetch, key: env.TALLY_KEY, origin: originOf(env) }, storage });
}

/** Reserve so much from an account's meter, or what it has if that is enough. Null when tally cannot be asked. */
export async function reserveFrom(env: Env, meter: Meter, account: string, id: string, microdollars: number, atLeast: number): Promise<Reservation | null> {
  let got = await meter.reserve(account, microdollars, { id });
  const has = got.ok ? 0 : (got.available_microdollars ?? 0);
  if (!got.ok && got.code === "allowance_exhausted" && has >= atLeast && has < microdollars) got = await meter.reserve(account, has, { id });
  if (got.ok) return { ok: true, microdollars: got.amount };
  return got.code === "allowance_exhausted" ? { ok: false, topup_url: originOf(env) } : null;
}

export function tallyLedger(env: Env): Ledger {
  if (!env.TALLY_KEY) throw notSetUp();
  const payerOf = (member: string) => {
    const account = dbaAccount(member);
    if (account === null) throw new ApiError("unavailable", `${member} has no account in tally`, { reason: "payer_without_account" });
    return { account, object: env.PAYER.get(env.PAYER.idFromName(account)) };
  };
  return {
    async reserve({ payer, id, microdollars, atLeast }) {
      const { account, object } = payerOf(payer);
      const got = await object.reserve(account, id, microdollars, atLeast);
      if (got === null) throw new ApiError("unavailable", "tally could not be reached, so nothing can be charged", { reason: "ledger_unavailable" });
      return got;
    },
    async commit({ payer, id }, microdollars) {
      const { account, object } = payerOf(payer);
      await object.commit(account, id, microdollars);
    },
    async allowance(payer) {
      const { account, object } = payerOf(payer);
      return object.allowance(account);
    },
  };
}
