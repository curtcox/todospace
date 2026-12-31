// The one Durable Object that remembers the instance's faults (worker/src/faults.ts), so that its operator is told of each once,
// with how often it happened, and not at every call. It is apart from D1, which may be what is failing.
import { DurableObject } from "cloudflare:workers";
import { DAY_MS, HOUR_MS, encodeBytes } from "@todospace/spec";
import { problemReportsOf, type Env } from "../env.ts";
import type { Fault, FaultsObject } from "../objects.ts";
import { reportFault } from "../providers/reports.ts";

/** How long a service elsewhere is failing before it is worth telling. */
const LASTS_MS = 10 * 60_000;
/** The most reports in a UTC day: SubEtha takes 20 from one sender, and each costs the operator. */
const REPORTS_A_DAY = 10;
/** How long one is kept that could not be told. */
const KEPT_MS = 7 * DAY_MS;
/** The most faults remembered at once. */
const MOST_FAULTS = 150;

interface Kept extends Fault {
  first: number;
  last: number;
  /** How often since the operator was last told, or since it began. */
  times: number;
  told: number | null;
  /** When it was last tried to tell them. */
  tried: number | null;
}
interface Today {
  day: number;
  sent: number;
}
const FAULT = "fault:";
const keyOf = ({ code, reason, doing }: Fault): string => `${FAULT}${code}/${reason}/${doing}`;

/** Whether to tell the operator now: of what is new at once, unless it may pass; of what goes on, once a day; and not again soon after failing to. */
function isDue({ urgency, first, last, times, told, tried }: Kept, now: number): boolean {
  if (times === 0 || (tried !== null && now - tried < HOUR_MS)) return false;
  if (told !== null) return now - told >= DAY_MS;
  return urgency === "at_once" || last - first >= LASTS_MS;
}

/** Whether a fault has ended, so that the next is a new one. */
const isOver = ({ urgency, last, told }: Kept, now: number): boolean => now - last > (urgency === "if_it_lasts" && told === null ? HOUR_MS : DAY_MS);

/** Whether the operator has yet to hear of some of it: one that passed by itself, before it was worth telling, is not owed. */
const isOwed = ({ urgency, told, times }: Kept): boolean => times > 0 && (told !== null || urgency === "at_once");

export class FaultsDO extends DurableObject<Env> implements FaultsObject {
  async note(fault: Fault): Promise<void> {
    const now = Date.now();
    const key = keyOf(fault);
    const before = await this.ctx.storage.get<Kept>(key);
    if (before === undefined && (await this.ctx.storage.list({ prefix: FAULT, limit: MOST_FAULTS })).size >= MOST_FAULTS) return;
    const kept: Kept = before === undefined || (isOver(before, now) && !isOwed(before)) ? { ...fault, first: now, last: now, times: 1, told: null, tried: null } : { ...before, ...fault, last: now, times: before.times + 1 };
    await this.ctx.storage.put(key, kept);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + HOUR_MS);
    await this.tellIfDue(key, now);
  }

  /** What went on since it was told, or could not be told, is told now; what is over is forgotten. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    for (const key of (await this.ctx.storage.list({ prefix: FAULT })).keys()) {
      await this.tellIfDue(key, now);
      const left = await this.ctx.storage.get<Kept>(key);
      // What is owed stays until it is told, or for a week.
      if (left !== undefined && isOver(left, now) && (!isOwed(left) || now - left.last > KEPT_MS)) await this.ctx.storage.delete(key);
    }
    if ((await this.ctx.storage.list({ prefix: FAULT, limit: 1 })).size > 0) await this.ctx.storage.setAlarm(now + HOUR_MS);
  }

  private async tellIfDue(key: string, now: number): Promise<void> {
    const to = problemReportsOf(this.env);
    const kept = await this.ctx.storage.get<Kept>(key);
    const day = Math.floor(now / DAY_MS);
    const today = await this.ctx.storage.get<Today>("today");
    const sent = today?.day === day ? today.sent : 0;
    if (to === null || kept === undefined || !isDue(kept, now) || sent >= REPORTS_A_DAY) return;
    // Counted first, so that calls failing meanwhile send no more.
    await this.ctx.storage.put<Kept | Today>({ [key]: { ...kept, tried: now }, today: { day, sent: sent + 1 } });
    try {
      const { code, reason, doing, times, first, last, request } = kept;
      await reportFault(this.env, to, await this.device(), { code, reason, doing, times, first: new Date(first).toISOString(), last: new Date(last).toISOString(), request });
    } catch (e) {
      console.error("could not report a fault", e);
      return;
    }
    const since = await this.ctx.storage.get<Kept>(key);
    if (since !== undefined) await this.ctx.storage.put<Kept>(key, { ...since, told: now, tried: null, times: since.times - kept.times });
  }

  /** What this instance calls itself to the topic: random, and the same each time. */
  private async device(): Promise<string> {
    const had = await this.ctx.storage.get<string>("sender");
    if (had !== undefined) return had;
    const made = encodeBytes(crypto.getRandomValues(new Uint8Array(32))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    await this.ctx.storage.put("sender", made);
    return made;
  }
}
