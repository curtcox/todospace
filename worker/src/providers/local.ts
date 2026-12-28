// Local stand-ins (PLAN §6.3): no accounts, no network. Each records what it would have done.
// The local ledger allows everything unless a payer has a balance set (PUT /dev/ledger/{payer}),
// so tests and local runs can see an allowance run out. This file owns the dev_ledger and
// dev_reservations tables: everything else reaches them through localLedgerAdmin.
import { DAY_MS, SERVICE_NAME, isRecord, type ReservationState } from "@todospace/spec";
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

/** What a stand-in records for a message or a text, and for an acknowledgement of one. */
const PUBLISHED = "published";
const ACKNOWLEDGED = "acknowledge";

/** Acknowledge a message as someone who got it, by the way they got it. The first counts, as at SubEtha. */
export const acknowledgeLocally = (rec: Recorder, id: string, via: string): Promise<void> => rec.record("messaging", ACKNOWLEDGED, { id, via });

/** How often a stand-in's stream looks for messages, and for how long before the listener has to begin again. */
const STREAM = { look_ms: 250, looks: 1200 } as const;

/** A topic's messages as SubEtha streams them, one JSON object a line: those with any of the tags, sent since a time in seconds, then as they come. */
export function streamLocally(rec: Recorder, topic: string, tags: readonly string[], since: number): ReadableStream<Uint8Array> {
  const text = new TextEncoder();
  let seen = 0;
  let looks = 0;
  let gone = false;
  const isGone = () => gone;
  return new ReadableStream({
    start: (to) => {
      // Something at once, so that the listener is answered.
      to.enqueue(text.encode("\n"));
    },
    async pull(to) {
      for (; looks < STREAM.looks && !isGone(); looks++) {
        const fresh = (await rec.list("messaging")).filter((m) => m.seq > seen && m.created_at >= since * 1000 && m.action === PUBLISHED);
        seen = fresh.at(-1)?.seq ?? seen;
        const lines = fresh.flatMap(({ payload }) => (isRecord(payload) && payload.topic === topic && Array.isArray(payload.tags) && payload.tags.some((t) => tags.includes(String(t))) ? [`${JSON.stringify({ event: "message", ...payload })}\n`] : []));
        if (isGone()) return;
        if (lines.length > 0) {
          to.enqueue(text.encode(lines.join("")));
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, STREAM.look_ms));
      }
      if (!isGone()) to.close();
    },
    cancel: () => {
      gone = true;
    },
  });
}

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
    // Nobody is asked, so any key will do.
    tryKey: async () => undefined,
    async publish(_key, { cid, bytes, type, keep_months, now }) {
      const kept_until = now + keep_months * 30 * DAY_MS;
      const before = (await rec.list("content")).find(({ payload }) => isRecord(payload) && payload.cid === cid);
      if (before !== undefined) return { kept_until, microdollars: 0 };
      await rec.record("content", PUBLISHED, { cid, size: bytes.length, type, keep_months });
      return { kept_until, microdollars: 465 };
    },
  };
}
