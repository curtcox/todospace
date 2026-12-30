// What the detectors look at (PLAN §5.9), counted in the organization's tables, and what they find
// (worker/src/analysis/detect.ts). Only what the detectors that are on look at is read.
import { HOUR_MS, SYSTEM_ACTOR, isSatisfied, type EventType, type Finding, type TaskState } from "@todospace/spec";
import { answerIn } from "../analysis/answers.ts";
import { WAITING_WORDS, namedIn, waitIn } from "../analysis/waits.ts";
import { NOTHING, detect, lookedAt, type Facts, type Waiting } from "../analysis/detect.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { chancesMissed } from "./forecast.ts";
import { pausedNow } from "./pause.ts";
import { detectorPolicy, scoringPolicy } from "./policies.ts";
import { BAD_ENDS, READY, UNFINISHED_STATES, WORKABLE_STATES, flowIs, inFlow, outcomeIn, outcomeIs, startsBy, stateIn, stateIs } from "./sets.ts";
import { askedSince } from "./workers.ts";

/** How many tasks a detector has alerts of their own for, the worst first. */
const SHOWN = 100;

export const countOpen = (db: OrgDb): number => db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM tasks WHERE ${stateIn(WORKABLE_STATES)}`)?.n ?? 0;
type Count = { at: number; n: number };
/** The last count from then or before. */
export const countAt = (db: OrgDb, at: number): Count | undefined => db.one<Count>("SELECT at, n FROM open_counts WHERE at <= ? ORDER BY at DESC LIMIT 1", at);

/** The ready tasks that nothing has happened to since then. */
const waitingSince = (db: OrgDb, call: OrgCall, since: number): Waiting[] =>
  db.all<Waiting>(
    `SELECT queue, needs, COUNT(*) AS n FROM tasks WHERE ${READY} AND updated_at <= ?1 AND ${startsBy("?1")} GROUP BY queue, needs`,
    Math.min(since, call.now),
  );

const worst = <T extends { id: string }>(rows: T[], by: (row: T) => number): T[] => rows.sort((a, b) => by(b) - by(a) || (a.id < b.id ? -1 : 1)).slice(0, SHOWN);

/** Unfinished tasks with a deadline, the most likely to be late first; and whether a forecast had to be made to tell. */
function dueTasks(db: OrgDb, call: OrgCall): { due: Facts["due"]; foretold: boolean } {
  const rows = db.all<{ id: string; title: string; due: number }>(`SELECT id, title, due FROM tasks INDEXED BY tasks_state_due WHERE ${stateIn(UNFINISHED_STATES)} AND due IS NOT NULL`);
  const chances = rows.some((r) => r.due > call.now) ? chancesMissed(db, call.now) : null;
  const due = rows.map((r) => ({ ...r, over: r.due <= call.now, chance: r.due <= call.now ? 1 : (chances?.get(r.id) ?? 0) }));
  return { due: worst(due, (t) => t.chance).map((t) => ({ ...t, due: iso(t.due) })), foretold: chances !== null };
}

/** In SQL, whether a task is a decision, as its index has it: it asks something, or needs what Tasklines calls it. */
const DECIDES = "(asks_json IS NOT NULL OR instr(',' || needs || ',', ',decide,') > 0)";
/** How many of the notes on a decision are read, the latest. */
const NOTES_READ = 20;

/** What was said of a task, the oldest first: its text and notes, or only the notes since it was last reopened, which is to have it answered anew. */
function saidOf(db: OrgDb, { id, body }: { id: string; body: string }): string[] {
  const reopened = db.one<{ at: number }>("SELECT at FROM events WHERE subject = ? AND type = ? ORDER BY seq DESC LIMIT 1", id, "task.reopened" satisfies EventType)?.at;
  const notes = db.all<{ text: string }>(`SELECT text FROM notes WHERE task_id = ? AND at >= ? ORDER BY id DESC LIMIT ${String(NOTES_READ)}`, id, reopened ?? 0).map((n) => n.text);
  return [...(reopened === undefined ? [body] : []), ...notes.reverse()];
}

/** How many tasks that have the words of a wait are read, at most. */
const WAITS_READ = 200;

/** Ready tasks that nothing holds back, though something said of them reads as if it did. */
function putOff(db: OrgDb, call: OrgCall): Facts["put_off"] {
  const rows = db.all<{ id: string; title: string; body: string; source: string | null }>(
    `SELECT DISTINCT t.id, t.title, t.body, t.external_source AS source FROM task_search s CROSS JOIN task_texts x ON x.id = s.rowid CROSS JOIN tasks t ON t.id = x.task_id
     WHERE s.task_search MATCH ? AND ${READY} AND t.starts IS NULL AND ${startsBy("?")} AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.task_id = t.id) LIMIT ${String(WAITS_READ)}`,
    WAITING_WORDS,
    call.now,
  );
  const found = rows.flatMap(({ body, source, ...t }) => {
    const says = waitIn(saidOf(db, { id: t.id, body }), iso(call.now).slice(0, 10));
    if (says === null) return [];
    const named = namedIn(says).flatMap((name) => db.all<{ id: string; title: string; state: TaskState }>("SELECT id, title, state FROM tasks WHERE id = ?1 OR (external_source = ?2 AND external_id = ?1)", name, source).filter((n) => n.id !== t.id));
    const waited = named.find((n) => !isSatisfied(n.state));
    // What it was to wait for is over.
    if (named.length > 0 && waited === undefined) return [];
    return [{ ...t, says, names: waited === undefined ? null : `“${waited.title}” (${waited.id})` }];
  });
  return found.slice(0, SHOWN);
}

/** What the detectors find wrong now, by the policy in force; and whether a forecast was made, which costs. */
export function findings(db: OrgDb, call: OrgCall): { found: Finding[]; foretold: boolean } {
  const policy = detectorPolicy(db);
  const ago = (h: number) => call.now - h * HOUR_MS;
  const recent = ago(policy.recent_h);
  let foretold = false;

  /** How each is read. */
  const read: { [K in keyof Facts]: () => Facts[K] } = {
    paused: () => pausedNow(db) !== null,
    offers: () => askedSince(db, ago(policy.active_h)).map((w) => w.offers),
    unassignable: () => waitingSince(db, call, ago(policy.unassignable_h)),
    untaken: () => waitingSince(db, call, ago(policy.untaken_h)),
    starved: () => waitingSince(db, call, ago(policy.starved_h)),
    taken: () =>
      db.all<Waiting>(
        "SELECT t.queue, t.needs, COUNT(DISTINCT t.id) AS n FROM attempts a INDEXED BY attempts_ended CROSS JOIN tasks t ON t.id = a.task_id WHERE a.ended_at >= ?1 AND t.created_at >= ?1 GROUP BY t.queue, t.needs",
        ago(policy.starved_h),
      ),
    failed: () =>
      worst(
        db.all<{ id: string; title: string; n: number }>(
          `SELECT t.id, t.title, (SELECT COUNT(*) FROM attempts a WHERE a.task_id = t.id AND ${outcomeIn(BAD_ENDS, "a")}) AS n
           FROM tasks t WHERE ${stateIn(WORKABLE_STATES, "t")} AND t.attempts >= ?`,
          policy.failing_after,
        ),
        (t) => t.n,
      ),
    open: () => ({ now: countOpen(db), before: countAt(db, ago(policy.growth_h))?.n ?? null }),
    held: () => {
      const { default_p50_h } = scoringPolicy(db);
      return worst(
        db
          .all<{ id: string; title: string; worker: string; since: number; est: number | null }>(
            "SELECT t.id, t.title, l.worker, l.issued_at AS since, COALESCE(t.est_p90_h, t.est_p50_h) AS est FROM leases l CROSS JOIN tasks t ON t.id = l.task_id WHERE l.expires_at > ?",
            call.now,
          )
          .map(({ since, est, ...t }) => ({ ...t, held_h: (call.now - since) / HOUR_MS, est_h: est ?? default_p50_h })),
        (t) => t.held_h / t.est_h,
      );
    },
    done: () =>
      db.one<{ now: number; before: number }>(
        `SELECT COALESCE(SUM(e.at >= ?1), 0) AS now, COALESCE(SUM(e.at < ?1), 0) AS before FROM events e INDEXED BY events_flow WHERE ${flowIs("task.done", "e")} AND e.at >= ?2`,
        recent,
        ago(2 * policy.recent_h),
      ) ?? NOTHING.done,
    due: () => {
      const { due, ...made } = dueTasks(db, call);
      ({ foretold } = made);
      return due;
    },
    after_cancelled: () =>
      db.all<Facts["after_cancelled"][number]>(
        `SELECT DISTINCT t.id, t.title, p.title AS cancelled FROM events e INDEXED BY events_flow CROSS JOIN tasks p ON p.id = e.subject CROSS JOIN edges d ON d.after_id = p.id CROSS JOIN tasks t ON t.id = d.task_id
         WHERE ${flowIs("task.cancelled", "e")} AND e.at >= ? AND ${stateIs("cancelled", "p")} AND d.via IS NULL AND ${stateIn(WORKABLE_STATES, "t")} LIMIT ${String(SHOWN)}`,
        recent,
      ),
    outside: () =>
      worst(
        db
          // With MIN, the title and the times are those of the first task that waits.
          .all<{ id: string; title: string; n: number; source: string; there: string; since: number; cancelled: number }>(
            `SELECT MIN(t.id) AS id, t.title, COUNT(*) AS n, x.source, x.external_id AS there, MAX(COALESCE(x.since, 0), t.created_at) AS since, x.cancelled
             FROM externals x INDEXED BY externals_waited CROSS JOIN edges e ON e.after_id = x.id CROSS JOIN tasks t ON t.id = e.task_id
             WHERE x.happened_at IS NULL AND e.via IS NULL AND ${stateIn(UNFINISHED_STATES, "t")} GROUP BY x.id`,
          )
          .map(({ since, cancelled, ...t }) => ({ ...t, waited_h: (call.now - since) / HOUR_MS, cancelled: cancelled === 1 }))
          .filter((t) => t.cancelled || t.waited_h >= policy.outside_h),
        (t) => t.waited_h,
      ),
    put_off: () => putOff(db, call),
    split: () => db.all<Facts["split"][number]>(`SELECT id, title, parent FROM tasks WHERE ${stateIs("decomposed")}`),
    ended: () =>
      db.all<Facts["ended"][number]>(
        `SELECT a.worker, t.queue, COUNT(*) AS n, SUM(${outcomeIn(BAD_ENDS, "a")}) AS bad, SUM(${outcomeIs("done", "a")} AND NOT a.elsewhere AND a.ended_at - a.started_at < ?) AS fast
         FROM attempts a INDEXED BY attempts_ended CROSS JOIN tasks t ON t.id = a.task_id WHERE a.ended_at >= ? AND ${outcomeIn(["done", "decomposed", ...BAD_ENDS], "a")} GROUP BY a.worker, t.queue`,
        policy.too_fast_s * 1000,
        recent,
      ),
    reopened: () =>
      worst(
        db.all<{ id: string; title: string; n: number }>(
          `SELECT t.id, t.title, COUNT(*) AS n FROM events e INDEXED BY events_flow CROSS JOIN tasks t ON t.id = e.subject
           WHERE ${flowIs("task.reopened", "e")} AND e.at >= ? AND ${stateIn(UNFINISHED_STATES, "t")} GROUP BY t.id HAVING COUNT(*) >= ?`,
          recent,
          policy.reopened_after,
        ),
        (t) => t.n,
      ),
    answered: () =>
      db
        .all<{ id: string; title: string; body: string }>(`SELECT id, title, body FROM tasks INDEXED BY tasks_deciding WHERE ${READY} AND ${DECIDES} AND ${startsBy("?")} ORDER BY id LIMIT ${String(SHOWN)}`, call.now)
        .flatMap(({ body, ...t }) => {
          const answer = answerIn(saidOf(db, { id: t.id, body }));
          return answer === null ? [] : [{ ...t, answer }];
        }),
    steering: () => db.all<Facts["steering"][number]>(`SELECT id, title, steering AS how FROM tasks INDEXED BY tasks_steering WHERE ${stateIn(UNFINISHED_STATES)} AND steering IS NOT NULL LIMIT ${String(SHOWN)}`),
    reported: () =>
      db.all<Facts["reported"][number]>(`SELECT e.actor AS worker, COUNT(*) AS n FROM events e INDEXED BY events_flow WHERE ${flowIs("task.reported", "e")} AND e.at >= ? AND e.actor <> ? GROUP BY e.actor`, ago(1), SYSTEM_ACTOR),
    before_revoked: () =>
      db.all<Facts["before_revoked"][number]>(
        `SELECT c.worker, (SELECT COUNT(DISTINCT e.subject) FROM events e INDEXED BY events_flow WHERE ${inFlow("e")} AND e.at BETWEEN c.at - ?1 AND c.at AND e.credential = c.credential) AS n FROM ended_credentials c WHERE c.at >= ?2`,
        policy.before_revoked_h * HOUR_MS,
        recent,
      ),
  };

  const facts: Facts = { ...NOTHING };
  const know = <K extends keyof Facts>(fact: K) => {
    facts[fact] = read[fact]();
  };
  lookedAt(policy).forEach(know);
  return { found: detect(facts, policy), foretold };
}

/** A credential that called here was revoked: what it did just before may not have been its owner's doing. Told again, it stays as it was. */
export function noteRevoked(db: OrgDb, call: OrgCall, credential: string, worker: string): void {
  db.run("INSERT OR IGNORE INTO ended_credentials (credential, worker, at) VALUES (?, ?, ?)", credential, worker, call.now);
}
/** Forget those revoked before then. */
export const forgetRevoked = (db: OrgDb, before: number): void => db.run("DELETE FROM ended_credentials WHERE at < ?", before);
