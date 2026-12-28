// Waking idle workers (PLAN §8.6). A worker that asks with `wake` and is given nothing sleeps: it listens at the
// organization's SubEtha topic for a message with a tag made for that ask, rather than ask again and
// again. When work may have become ready, each sleeper is put to the same choice as an ask
// (worker/src/analysis/assign.ts), and only those who would be given a task are woken, one for each task.
// This is what is kept; worker/src/durable/messenger.ts does the sending, outside any transaction.
import { MINUTE_MS, WAKE, defined, type InputOf, type WakeUp } from "@todospace/spec";
import { chooseWork, type Ask, type Choice, type ReadyTasks } from "../analysis/assign.ts";
import { NO_LIMITS } from "../analysis/capabilities.ts";
import { randomDigits } from "../ids.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { fitFor } from "./fit.ts";
import { heldBy } from "./leases.ts";
import { readyTasks } from "./order.ts";
import { pausedNow } from "./pause.ts";
import { wipPolicy } from "./policies.ts";
import { afterFailures, topicFailed, topicOf, topicWorks } from "./topics.ts";
import { allOf } from "./vocabulary.ts";
import { isPerson, saidIn } from "./workers.ts";

/** How long after work becomes ready before anyone is woken: one message does for all that is reported together, and those whose ask is held may take it first. */
const SOON_MS = 2000;
/** How many sleepers are looked at each time, those asleep longest first. Any past it ask again within the hour. */
const LOOKED_AT = 200;
/** How long before a message is sent it may have been wanted, by SubEtha's clock. */
const SKEW_S = 60;

/** What a worker offers, and the queues it keeps to; null is every one. */
interface Asked {
  status: NonNullable<InputOf<"ask_for_work">["status"]>;
  queues: readonly string[] | null;
}

/** An ask, as the choice takes it, of a person or not. */
export function askOf(db: OrgDb, { status, queues }: Asked, person: boolean, now: number): Ask {
  const policy = wipPolicy(db);
  return {
    now,
    paused: pausedNow(db) !== null,
    offered: allOf(db, status.capabilities ?? [], person),
    ...(queues !== null ? { queues } : {}),
    ...defined({ max_effort_h: status.max_effort_h }),
    ...(status.available_until !== undefined ? { available_until: Date.parse(status.available_until) } : {}),
    limit: Math.min(status.max_tasks ?? policy.per_worker, policy.per_worker_max),
  };
}

const lastEvent = (db: OrgDb): number => db.one<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM events")?.seq ?? 0;

/** Have whoever asked woken once there is work for them. Undefined where they are to ask again themselves. */
export function sleep(db: OrgDb, call: OrgCall, { status, queues }: Asked, choice: Extract<Choice, { kind: "wait" }>): WakeUp | undefined {
  const topic = topicOf(db, "wake_topic");
  // At its limit it is for the worker itself to change that, and past its hours nobody will.
  if (topic === undefined || choice.reason === "wip_limit_reached" || choice.reason === "outside_availability") return undefined;
  const asked = [JSON.stringify(status), JSON.stringify(queues)] as const;
  // One worker may run in several places. Those that ask alike share a tag, and are woken together. After a message that
  // may have been sent though it failed, a tag of its own keeps that message from waking it again and again.
  const alike = topic.problem === null ? db.one<{ tag: string }>("SELECT tag FROM sleepers WHERE worker = ? AND status_json = ? AND queues_json = ? LIMIT 1", call.actor, ...asked) : undefined;
  const tag = alike?.tag ?? `w_${randomDigits(20)}`;
  db.run("INSERT OR REPLACE INTO sleepers (tag, worker, status_json, queues_json, seen, slept_at) VALUES (?, ?, ?, ?, ?, ?)", tag, call.actor, ...asked, lastEvent(db), call.now);
  const until = choice.next_at === null ? WAKE.recheck_s : Math.ceil((choice.next_at - call.now) / 1000);
  return { topic: topic.topic, tag, since: Math.floor(call.now / 1000) - SKEW_S, recheck_s: Math.max(1, Math.min(WAKE.recheck_s, until)) };
}

/** Work may have become ready: see soon whether a sleeper could take it. */
export const wakeSoon = (db: OrgDb, now: number): void => {
  db.run("UPDATE wake_topic SET ready = (SELECT MAX(seq) FROM events), act_at = COALESCE(act_at, ?) WHERE one = 1 AND EXISTS (SELECT 1 FROM sleepers)", now + SOON_MS);
};

/** When sleepers are next to be looked at. */
export const nextWaking = (db: OrgDb): number | null => db.one<{ at: number | null }>("SELECT act_at AS at FROM wake_topic WHERE one = 1")?.at ?? null;

/** Those who slept before the latest work became ready. The others have seen it, and there was nothing for them. */
const UNSEEN = "FROM sleepers WHERE seen < (SELECT ready FROM wake_topic WHERE one = 1)";

/** The ready tasks but for those spoken for. */
const without = (tasks: ReadyTasks, taken: ReadonlySet<string>): ReadyTasks => ({
  groups: tasks.groups,
  *bestFirst(group) {
    for (const task of tasks.bestFirst(group)) if (!taken.has(task.id)) yield task;
  },
});

/** A sleeper to wake. */
export type Sleeper = { worker: string; tag: string };

/** The sleepers to wake now, if it is time to look. */
export function dueToWake(db: OrgDb, now: number): Sleeper[] {
  if ((nextWaking(db) ?? Infinity) > now) return [];
  // Whoever slept longer ago than any sleeps has asked again since, or is gone.
  db.run("DELETE FROM sleepers WHERE slept_at < ?", now - WAKE.recheck_s * 1000 - MINUTE_MS);
  const ready = readyTasks(db, now);
  const taken = new Set<string>();
  const due: Sleeper[] = [];
  const asleep = db.all<{ worker: string; tag: string; status_json: string; queues: string | null }>(`SELECT worker, tag, status_json, queues_json AS queues ${UNSEEN} ORDER BY seen LIMIT ?`, LOOKED_AT);
  for (const { worker, tag, status_json, queues } of asleep) {
    if (due.length === WAKE.tags) break;
    const held = heldBy(db, worker, now).map((l) => ({ lease: l.id, issued_at: l.issued_at, reachable: true }));
    const { fit } = fitFor(db, { org: "", actor: worker, credential: null, ...NO_LIMITS, now });
    const choice = chooseWork(askOf(db, { status: saidIn(status_json), queues: queuesIn(queues) }, isPerson(worker), now), held, without(ready, taken), fit);
    if (choice.kind !== "lease") continue;
    taken.add(choice.task);
    due.push({ worker, tag });
  }
  if (due.length === 0) db.run("UPDATE wake_topic SET act_at = NULL, failures = 0 WHERE one = 1");
  return due;
}

function queuesIn(json: string | null): readonly string[] | null {
  const queues: unknown = json === null ? null : JSON.parse(json);
  return Array.isArray(queues) ? queues.map(String) : null;
}

/** They were told. If the work is still there in a while, someone else is: one who was told may have gone. */
export function woken(db: OrgDb, told: readonly Sleeper[], now: number): void {
  for (const { worker, tag } of told) db.run("DELETE FROM sleepers WHERE worker = ? AND tag = ?", worker, tag);
  db.run(`UPDATE wake_topic SET act_at = CASE WHEN EXISTS (SELECT 1 ${UNSEEN}) THEN ? END, failures = 0 WHERE one = 1`, now + (told.length === WAKE.tags ? SOON_MS : MINUTE_MS));
  topicWorks(db, "wake_topic");
}

/** They could not be told: why, and when to try again. */
export function notWoken(db: OrgDb, why: string, now: number): void {
  const failures = db.one<{ failures: number }>("UPDATE wake_topic SET failures = failures + 1 WHERE one = 1 RETURNING failures")?.failures ?? 1;
  db.run("UPDATE wake_topic SET act_at = ? WHERE one = 1", now + afterFailures(failures));
  topicFailed(db, "wake_topic", why, now);
}
