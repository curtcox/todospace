// The SubEtha topics an organization uses, each named by an owner with a credential of theirs: one its
// alerts go to (alert-topic.ts, telling.ts), and one that wakes idle workers (wake-topic.ts, waking.ts).
import { HOUR_MS, MINUTE_MS } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { iso } from "../time.ts";
import type { OrgDb } from "./db.ts";

/** The table of each, which has one row at most. */
export type TopicTable = "alert_topic" | "wake_topic";
export type TopicRow = { topic: string; token_sealed: string; set_by: string; set_at: number; problem: string | null; problem_at: number | null };

export const topicOf = (db: OrgDb, table: TopicTable): TopicRow | undefined => db.one<TopicRow>(`SELECT topic, token_sealed, set_by, set_at, problem, problem_at FROM ${table} WHERE one = 1`);

/** What anyone may be told of it. */
export const shown = (t: TopicRow) => ({
  topic: t.topic,
  set_by: t.set_by,
  set_at: iso(t.set_at),
  problem: t.problem === null || t.problem_at === null ? null : { message: t.problem, at: iso(t.problem_at) },
});

/** The sealed token to use a topic with: the one given, or the one kept if it is the same topic. */
export function tokenFor(was: TopicRow | undefined, topic: string, given: string | undefined): string {
  const sealed = given ?? (was?.topic === topic ? was.token_sealed : undefined);
  if (sealed === undefined) throw new ApiError("conflict", `sending to ${topic} needs a token of its owner's`, { reason: "token_needed" });
  return sealed;
}

/** Why the last message could not be sent, for owners to see. */
export const topicFailed = (db: OrgDb, table: TopicTable, why: string, now: number): void => {
  db.run(`UPDATE ${table} SET problem = ?, problem_at = ? WHERE one = 1`, why, now);
};

/** SubEtha did what it was asked: whatever was wrong is not. */
export const topicWorks = (db: OrgDb, table: TopicTable): void => {
  db.run(`UPDATE ${table} SET problem = NULL, problem_at = NULL WHERE one = 1 AND problem IS NOT NULL`);
};

/** How long to wait before trying or asking again, when that long would do. */
export const between = (ms: number): number => Math.min(Math.max(ms, MINUTE_MS), HOUR_MS);
/** How long until what failed so many times is tried again. */
export const afterFailures = (failures: number): number => between(MINUTE_MS * 2 ** (failures - 1));
