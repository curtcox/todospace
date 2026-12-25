// Local stand-ins (PLAN §6.3): no accounts, no network. Each records what it would have done.
// The local ledger allows everything unless a payer has a balance set (PUT /dev/ledger/{payer}),
// so tests and local runs can see an allowance run out. This file owns the dev_ledger and
// dev_reservations tables: everything else reaches them through localLedgerAdmin.
import { SERVICE_NAME, computeCid, isRecord, type ReservationState } from "@todospace/spec";
import type { Recorder } from "./recorder.ts";
import type { Content, Ledger, Messaging } from "./types.ts";

export function localLedger(db: D1Database, rec: Recorder): Ledger {
  const balanceOf = async (payer: string): Promise<number | null> => (await db.prepare("SELECT balance FROM dev_ledger WHERE payer = ?").bind(payer).first<{ balance: number }>())?.balance ?? null;
  return {
    async reserve(r) {
      const { payer, id, atLeast } = r;
      if (!Number.isInteger(r.microdollars) || r.microdollars < 0) throw new Error("reservations are whole, non-negative micro-dollars");
      const existing = await db.prepare("SELECT microdollars FROM dev_reservations WHERE id = ?").bind(id).first<{ microdollars: number }>();
      if (existing) return { ok: true, ...existing };
      const balance = await balanceOf(payer);
      if (balance !== null && balance < atLeast) {
        await rec.record("ledger", "refused", r);
        return { ok: false, topup_url: null };
      }
      const microdollars = Math.min(r.microdollars, balance ?? Infinity);
      await db.batch([
        db.prepare("INSERT INTO dev_reservations (id, payer, sku, microdollars, state) VALUES (?, ?, '', ?, ?)").bind(id, payer, microdollars, "held" satisfies ReservationState),
        db.prepare("UPDATE dev_ledger SET balance = balance - ? WHERE payer = ?").bind(microdollars, payer),
      ]);
      await rec.record("ledger", "reserve", { payer, id, microdollars });
      return { ok: true, microdollars };
    },
    async commit({ id }, microdollars) {
      const res = await db.prepare("SELECT payer, microdollars, state FROM dev_reservations WHERE id = ?").bind(id).first<{ payer: string; microdollars: number; state: ReservationState }>();
      if (res?.state !== "held") return;
      if (microdollars > res.microdollars) throw new Error(`commit of ${microdollars} exceeds the ${res.microdollars} reserved`);
      const state: ReservationState = microdollars === 0 ? "released" : "committed";
      await db.batch([
        db.prepare("UPDATE dev_reservations SET state = ?, microdollars = ? WHERE id = ?").bind(state, microdollars, id),
        db.prepare("UPDATE dev_ledger SET balance = balance + ? WHERE payer = ?").bind(res.microdollars - microdollars, res.payer),
      ]);
      await rec.record("ledger", "commit", { id, microdollars });
    },
    allowance: balanceOf,
  };
}

/** Local mode's controls for the pretend ledger: the /dev routes and tests use these, never its tables. */
export interface LocalLedgerAdmin {
  /** Give a payer this many micro-dollars; payers without a balance are unlimited. */
  setBalance(payer: string, microdollars: number): Promise<void>;
  /** A payer's balance, or null when it is unlimited. */
  balance(payer: string): Promise<number | null>;
  /** Forget every balance and reservation. */
  reset(): Promise<void>;
}

export function localLedgerAdmin(db: D1Database): LocalLedgerAdmin {
  return {
    async setBalance(payer, microdollars) {
      if (!Number.isInteger(microdollars) || microdollars < 0) throw new Error("balances are whole, non-negative micro-dollars");
      await db.prepare("INSERT OR REPLACE INTO dev_ledger (payer, balance) VALUES (?, ?)").bind(payer, microdollars).run();
    },
    async balance(payer) {
      const row = await db.prepare("SELECT balance FROM dev_ledger WHERE payer = ?").bind(payer).first<{ balance: number }>();
      return row?.balance ?? null;
    },
    async reset() {
      await db.batch([db.prepare("DELETE FROM dev_ledger"), db.prepare("DELETE FROM dev_reservations")]);
    },
  };
}

/** What the stand-in records for a message, and for an acknowledgement of one. */
const PUBLISHED = "publish";
const ACKNOWLEDGED = "acknowledge";

/** Acknowledge a message as someone who got it, by the way they got it. The first counts, as at SubEtha. */
export const acknowledgeLocally = (rec: Recorder, id: string, via: string): Promise<void> => rec.record("messaging", ACKNOWLEDGED, { id, via });

export function localMessaging(rec: Recorder): Messaging {
  const recorded = async (action: string, id: string) => (await rec.list("messaging")).flatMap(({ action: was, payload }) => (was === action && isRecord(payload) && payload.id === id ? [payload] : []))[0];
  return {
    async publish({ topic }, message, key) {
      const id = `local-${key}`;
      if ((await recorded(PUBLISHED, id)) === undefined) await rec.record("messaging", PUBLISHED, { id, topic, ...message });
      return id;
    },
    async asked(_to, id) {
      if ((await recorded(PUBLISHED, id)) === undefined) return "gone";
      const ack = await recorded(ACKNOWLEDGED, id);
      return ack === undefined ? null : { via: String(ack.via) };
    },
    acknowledge: (_to, id) => acknowledgeLocally(rec, id, SERVICE_NAME),
  };
}

export function localContent(rec: Recorder): Content {
  return {
    async publish(bytes, opts) {
      const cid = await computeCid(bytes);
      await rec.record("content", "publish", { cid, size: bytes.length, retention_months: opts.retentionMonths });
      return { cid };
    },
  };
}
