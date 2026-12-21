// Local stand-ins (PLAN §6.3): no accounts, no network. Each records what it would have done.
// The local ledger allows everything unless a payer has a balance set (PUT /dev/ledger/{payer}),
// so tests and local runs can see an allowance run out.
import { computeCid } from "@todospace/spec";
import type { Recorder } from "./recorder.ts";
import type { Content, Ledger, Messaging, Scheduler } from "./types.ts";

export function localLedger(db: D1Database, rec: Recorder): Ledger {
  return {
    async reserve(r) {
      if (!Number.isInteger(r.microdollars) || r.microdollars < 0) throw new Error("reservations are whole, non-negative micro-dollars");
      const existing = await db.prepare("SELECT 1 FROM dev_reservations WHERE id = ?").bind(r.id).first();
      if (existing) return { ok: true };
      const row = await db.prepare("SELECT balance FROM dev_ledger WHERE payer = ?").bind(r.payer).first<{ balance: number }>();
      if (row && row.balance < r.microdollars) {
        await rec.record("ledger", "refused", r);
        return { ok: false, code: "allowance_exhausted", required_microdollars: r.microdollars, topup_url: null };
      }
      const stmts = [db.prepare("INSERT INTO dev_reservations (id, payer, sku, microdollars, state) VALUES (?, ?, ?, ?, 'held')").bind(r.id, r.payer, r.sku, r.microdollars)];
      if (row) stmts.push(db.prepare("UPDATE dev_ledger SET balance = balance - ? WHERE payer = ?").bind(r.microdollars, r.payer));
      await db.batch(stmts);
      await rec.record("ledger", "reserve", r);
      return { ok: true };
    },
    async commit(id, microdollars) {
      const res = await db.prepare("SELECT payer, microdollars, state FROM dev_reservations WHERE id = ?").bind(id).first<{ payer: string; microdollars: number; state: string }>();
      if (!res) throw new Error(`no reservation ${id}`);
      if (res.state !== "held") return;
      if (microdollars > res.microdollars) throw new Error(`commit of ${microdollars} exceeds the ${res.microdollars} reserved`);
      await db.batch([
        db.prepare("UPDATE dev_reservations SET state = 'committed', microdollars = ? WHERE id = ?").bind(microdollars, id),
        db.prepare("UPDATE dev_ledger SET balance = balance + ? WHERE payer = ?").bind(res.microdollars - microdollars, res.payer),
      ]);
      await rec.record("ledger", "commit", { id, microdollars });
    },
    async release(id) {
      const res = await db.prepare("SELECT payer, microdollars, state FROM dev_reservations WHERE id = ?").bind(id).first<{ payer: string; microdollars: number; state: string }>();
      if (!res || res.state !== "held") return;
      await db.batch([
        db.prepare("UPDATE dev_reservations SET state = 'released' WHERE id = ?").bind(id),
        db.prepare("UPDATE dev_ledger SET balance = balance + ? WHERE payer = ?").bind(res.microdollars, res.payer),
      ]);
      await rec.record("ledger", "release", { id });
    },
  };
}

export function localMessaging(rec: Recorder): Messaging {
  return {
    async publish(m) {
      await rec.record("messaging", "publish", m);
      return { id: `local-${m.idempotencyKey}` };
    },
  };
}

export function localScheduler(rec: Recorder): Scheduler {
  return {
    async putJob(j) {
      await rec.record("scheduler", "put_job", j);
    },
    async deleteJob(name) {
      await rec.record("scheduler", "delete_job", { name });
    },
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
