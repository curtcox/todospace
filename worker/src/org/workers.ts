// What is known of each worker: what it said when it last asked for work, and how its attempts
// have ended, by what the tasks needed (PLAN §5.5, demonstrated capabilities).
import { ASK_STATUS, LIST_LIMITS, MINUTE_MS, capabilitiesOf, parseJson, validate, type AttemptOutcome, type InputOf, type ReplyOf, type WorkerView } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { pageOf } from "../page.ts";
import { iso } from "../time.ts";
import { memberOf, type OrgCall, type OrgDb } from "./db.ts";
import { endedBadly } from "./sets.ts";
import { implications, type Who } from "./vocabulary.ts";

/** Keep what an ask says. A write is billed, so one that says nothing new is kept once a minute at most. */
export function noteAsk(db: OrgDb, call: OrgCall, status: InputOf<"ask_for_work">["status"] = {}): void {
  db.run(
    `INSERT INTO workers (worker, asked_at, status_json) VALUES (?, ?, ?)
     ON CONFLICT (worker) DO UPDATE SET asked_at = excluded.asked_at, status_json = excluded.status_json
     WHERE status_json <> excluded.status_json OR asked_at <= excluded.asked_at - ?`,
    call.actor,
    call.now,
    JSON.stringify(status),
    MINUTE_MS,
  );
}

/** Count how a worker's attempt at a task ended. */
export function countAttempt(db: OrgDb, worker: string, task: string, outcome: AttemptOutcome): void {
  db.run("INSERT INTO worker_attempts (worker, needs, outcome, n) SELECT ?, needs, ?, 1 FROM tasks WHERE id = ? ON CONFLICT (worker, needs, outcome) DO UPDATE SET n = n + 1", worker, outcome, task);
}

/** Outcomes that count for a capability, and against it. The others say nothing of what a worker can do. */
const shown = (outcome: AttemptOutcome): "done" | "failed" | null => (outcome === "done" ? "done" : endedBadly(outcome) ? "failed" : null);

function historyOf(db: OrgDb, worker: string): Pick<WorkerView, "attempts" | "demonstrated"> {
  const attempts = { done: 0, decomposed: 0, failed: 0, released: 0, expired: 0, revoked: 0 } satisfies Record<AttemptOutcome, number>;
  const skills = new Map<string, { done: number; failed: number }>();
  for (const { needs, outcome, n } of db.all<{ needs: string; outcome: AttemptOutcome; n: number }>("SELECT needs, outcome, n FROM worker_attempts WHERE worker = ?", worker)) {
    attempts[outcome] += n;
    const shows = shown(outcome);
    if (shows === null) continue;
    for (const name of capabilitiesOf(needs)) {
      const skill = skills.get(name) ?? { done: 0, failed: 0 };
      skill[shows] += n;
      skills.set(name, skill);
    }
  }
  return { attempts, demonstrated: [...skills].sort(([a], [b]) => (a < b ? -1 : 1)).map(([capability, counts]) => ({ capability, ...counts })) };
}

/** How many workers are looked at to say who else could take a task: past this there are enough. */
const ABOUT = 200;

/** Who a worker is, by its id: an agent's is that of the member it works for, a slash and its own. Local mode's agents have none, and pass for people here; what a call may do goes by the caller's own word (OrgCall.person). */
export const whoIs = (worker: string): Who => ({ person: !worker.includes("/"), member: memberOf(worker) });

/** The workers who asked for work since then, the latest first, with all that what they offered implies, and how many tasks they said they would hold. */
export function askedSince(db: OrgDb, since: number): { worker: string; offers: string[]; max_tasks: number | undefined }[] {
  const all = implications(db);
  return db
    .all<{ worker: string; status_json: string }>("SELECT worker, status_json FROM workers WHERE asked_at > ? ORDER BY asked_at DESC LIMIT ?", since, ABOUT)
    .map((r) => {
      const { capabilities = [], max_tasks } = saidIn(r.status_json);
      return { worker: r.worker, offers: all(capabilities, whoIs(r.worker)), max_tasks };
    });
}

export type WorkerRow = { worker: string; asked_at: number; status_json: string };

/** What a worker said when it asked. From before the fields of an ask changed it may no longer be such: the next ask replaces it. */
export function saidIn(status_json: string): WorkerView["said"] {
  const { value, problems } = validate(ASK_STATUS, parseJson(status_json));
  return problems.length ? {} : value;
}

function toWorker(db: OrgDb, call: OrgCall, r: WorkerRow): WorkerView {
  const holding = db.one<{ n: number }>("SELECT COUNT(*) AS n FROM leases WHERE worker = ? AND expires_at > ?", r.worker, call.now)?.n ?? 0;
  return { worker: r.worker, asked_at: iso(r.asked_at), said: saidIn(r.status_json), holding, ...historyOf(db, r.worker) };
}

/** One worker, if it has ever asked for work. */
export function findWorker(db: OrgDb, call: OrgCall, worker: string): WorkerView {
  const row = db.one<WorkerRow>("SELECT worker, asked_at, status_json FROM workers WHERE worker = ?", worker);
  if (row === undefined) throw new ApiError("not_found", `${worker} has not asked for work here`);
  return toWorker(db, call, row);
}

/** list_workers: everyone who has asked for work, by id, a page at a time. */
export function listWorkers(db: OrgDb, call: OrgCall, { limit = LIST_LIMITS.default, after = "" }: InputOf<"list_workers">): ReplyOf<"list_workers"> {
  const rows = db.all<WorkerRow>("SELECT worker, asked_at, status_json FROM workers WHERE worker > ? ORDER BY worker LIMIT ?", after, limit + 1);
  const { page, next } = pageOf(rows, limit, (r) => r.worker);
  return { workers: page.map((r) => toWorker(db, call, r)), next };
}
