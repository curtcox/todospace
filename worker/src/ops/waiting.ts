// Waiting for something to change in an organization (PLAN §6.2). The Worker sleeps and looks in on
// the organization's object now and then, rather than have it hold the call: a Worker is billed for
// CPU, not for time, but an object with a call or a timer under way is billed for all of it.
import { PRICE_UNITS, type OrgOperationName } from "@todospace/spec";
import type { Look, OrgObject } from "../objects.ts";
import type { OrgCall, Payment } from "../org/db.ts";
import type { OrgReply } from "../org/ops.ts";
import { randomDigits } from "../ids.ts";
import type { KeyedRequest } from "../replay.ts";

/** How often to look, so how late a change may be noticed. */
export const LOOK_MS = 1000;

/** Units of waiting in so long. */
const waitedUnits = (ms: number): number => Math.ceil(ms / (PRICE_UNITS.waiting_s * 1000));

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** A name for one wait, by which the object counts how many a caller has. */
export const newWaiter = (): string => randomDigits(20);

/** One operation, as the object is asked to run it. */
interface Asked {
  name: OrgOperationName;
  call: OrgCall;
  input: unknown;
  dryRun: boolean;
  keyed: KeyedRequest | null;
}

/**
 * Run an operation, and one whose answer may get better again once there is a change, its recheck time
 * or its wait_s has come. The caller may have lost their place meanwhile, so each time `standing`
 * says what the call would be if made now; null ends the wait with the answer there is.
 */
export async function runWaiting(object: Pick<OrgObject, "run" | "look">, { name, call, input, dryRun, keyed }: Asked, standing: () => Promise<OrgCall | null>): Promise<OrgReply> {
  const waiter = newWaiter();
  const since = Date.now();
  let reply = await object.run(name, call, input, dryRun, keyed, { id: waiter, last: false });
  // A dry run says what would be answered now: waiting costs, and it is not charged.
  if (dryRun || !reply.ok || reply.wait === undefined) return reply;
  const wait_ms = reply.wait.wait_s * 1000;
  let charged = 0;
  while (reply.ok && reply.wait !== undefined && Date.now() < since + wait_ms) {
    await changeOrTime(() => object.look({ id: waiter, caller: call.actor }), reply.wait.ready, Math.min(since + wait_ms, Date.now() + reply.wait.recheck_s * 1000));
    const now = await standing();
    if (now === null) break;
    const waited = waitedUnits(Math.min(Date.now() - since, wait_ms));
    reply = await object.run(name, { ...now, waited: waited - charged }, input, dryRun, keyed, { id: waiter, last: Date.now() >= since + wait_ms });
    charged = waited;
  }
  return reply;
}

/** Until work may have become ready, or it is time. */
async function changeOrTime(look: () => Promise<Look | null>, ready: string | undefined, until: number): Promise<void> {
  for (;;) {
    await sleep(Math.min(LOOK_MS, until - Date.now()));
    if (Date.now() >= until || (await look())?.ready !== ready) return;
  }
}

/** What to watch an organization for, and how. */
export interface Watch {
  waiter: string;
  /** Wait for a change after this one. */
  since: number;
  wait_ms: number;
  /** How long between two looks. */
  apart_ms: number;
  gone: AbortSignal;
}

/**
 * The organization's latest change, waiting for one after `since`. Null for a caller with too many
 * waiting, or when the wait cannot be paid for.
 */
export async function nextChange(object: Pick<OrgObject, "look" | "charge">, caller: string, payment: Payment, { waiter, since, wait_ms, apart_ms, gone }: Watch): Promise<number | null> {
  const from = Date.now();
  for (;;) {
    const seen = await object.look({ id: waiter, caller: `${caller} (stream)` });
    if (seen === null) return null;
    const waited = Date.now() - from;
    if (seen.change > since || waited >= wait_ms || gone.aborted) {
      const units = waitedUnits(Math.min(waited, wait_ms));
      return units > 0 && (await object.charge(payment, "waiting", units)) !== null ? null : seen.change;
    }
    await sleep(Math.min(apart_ms, wait_ms - waited));
  }
}
