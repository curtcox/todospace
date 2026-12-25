// The SubEtha topic that wakes an organization's idle workers (PLAN §8.6), which an owner sets.
import type { InputOf, ReplyOf } from "@todospace/spec";
import type { OrgCall, OrgDb } from "./db.ts";
import { shown, tokenFor, topicOf } from "./topics.ts";

/** get_wake_topic */
export function getWakeTopic(db: OrgDb): ReplyOf<"get_wake_topic"> {
  const topic = topicOf(db, "wake_topic");
  return { sent_to: topic === undefined ? null : shown(topic) };
}

/** set_wake_topic. The Worker has tried the token, and sealed it (worker/src/ops/topics.ts). */
export function setWakeTopic(db: OrgDb, call: OrgCall, { topic, token }: InputOf<"set_wake_topic">): ReplyOf<"set_wake_topic"> {
  const was = topicOf(db, "wake_topic");
  const sealed = tokenFor(was, topic, token);
  // Those who sleep listen at the topic they were told of.
  if (was?.topic !== topic) db.run("DELETE FROM sleepers");
  db.run(
    `INSERT INTO wake_topic (one, topic, token_sealed, set_by, set_at) VALUES (1, ?, ?, ?, ?)
     ON CONFLICT (one) DO UPDATE SET topic = excluded.topic, token_sealed = excluded.token_sealed, set_by = excluded.set_by, set_at = excluded.set_at,
       problem = NULL, problem_at = NULL, failures = 0, act_at = CASE WHEN act_at IS NOT NULL THEN excluded.set_at END`,
    topic,
    sealed,
    call.actor,
    call.now,
  );
  db.event(call, "wake_topic.set", null, { topic });
  return getWakeTopic(db);
}

/** remove_wake_topic. Nothing changes if there was none. */
export function removeWakeTopic(db: OrgDb, call: OrgCall): ReplyOf<"remove_wake_topic"> {
  const was = topicOf(db, "wake_topic");
  if (was !== undefined) {
    db.run("DELETE FROM wake_topic WHERE one = 1");
    db.run("DELETE FROM sleepers");
    db.event(call, "wake_topic.removed", null, { topic: was.topic });
  }
  return { sent_to: null };
}
