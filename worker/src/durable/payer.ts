// One Durable Object per account that pays (PLAN §6.1): its tally meter, which must be in one place
// to be right. Organizations reserve from it; it settles with tally in batches, on its alarm.
import { DurableObject } from "cloudflare:workers";
import type { Meter } from "../../vendor/tally/index.js";
import type { Env } from "../env.ts";
import type { PayerObject } from "../objects.ts";
import { meterOf, reserveFrom } from "../providers/tally.ts";
import type { Reservation } from "../providers/types.ts";

export class PayerDO extends DurableObject<Env> implements PayerObject {
  /** One meter for the object's life: it takes calls on an account one at a time. */
  private made: Meter | null = null;
  private get meter(): Meter {
    return (this.made ??= meterOf(this.env, this.ctx.storage));
  }

  async reserve(account: string, id: string, microdollars: number, atLeast: number): Promise<Reservation | null> {
    try {
      return await reserveFrom(this.env, this.meter, account, id, microdollars, atLeast);
    } finally {
      // Renewing its lease may have left a settlement to send again.
      await this.schedule();
    }
  }

  /** Charge what was spent of a reservation, and free the rest. One already settled is not again. */
  async commit(account: string, id: string, microdollars: number): Promise<void> {
    await this.meter.commit({ id, account }, microdollars);
    await this.schedule();
  }

  async allowance(account: string): Promise<number | null> {
    const seen = await this.meter.refresh(account);
    return seen.ok ? seen.allowance_microdollars : null;
  }

  override async alarm(): Promise<void> {
    await this.meter.flush();
    await this.schedule();
  }

  private async schedule(): Promise<void> {
    const at = await this.meter.nextFlushAt();
    if (at === null) return;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at) await this.ctx.storage.setAlarm(at);
  }
}
