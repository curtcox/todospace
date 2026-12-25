// The SubEtha topic an organization's alerts are sent to (PLAN §5.10), which an owner sets.
import { MOST, type AlertTopicView, type InputOf, type ReplyOf } from "@todospace/spec";
import { alertsNow } from "./alerts.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { forgetMessages, idsOnly, retryMessages, tell } from "./telling.ts";
import { shown, tokenFor, topicOf } from "./topics.ts";

/** Where alerts are sent; null if nowhere. */
export function sentTo(db: OrgDb): AlertTopicView | null {
  const topic = topicOf(db, "alert_topic");
  return topic === undefined ? null : { ...shown(topic), ids_only: idsOnly(db) === true };
}

/** get_alert_topic */
export const getAlertTopic = (db: OrgDb): ReplyOf<"get_alert_topic"> => ({ sent_to: sentTo(db) });

/** set_alert_topic. The Worker has tried the token, and sealed it (worker/src/ops/topics.ts). */
export function setAlertTopic(db: OrgDb, call: OrgCall, { topic, token, ids_only = false }: InputOf<"set_alert_topic">): ReplyOf<"set_alert_topic"> {
  const was = topicOf(db, "alert_topic");
  const sealed = tokenFor(was, topic, token);
  db.run("INSERT OR REPLACE INTO alert_topic (one, topic, token_sealed, ids_only, set_by, set_at) VALUES (1, ?, ?, ?, ?, ?)", topic, sealed, Number(ids_only), call.actor, call.now);
  db.event(call, "alert_topic.set", null, { topic, ids_only });
  if (was?.topic === topic) retryMessages(db, call.now);
  else {
    forgetMessages(db);
    for (const a of alertsNow(db, MOST.alerts_sent)) if (a.state === "open") tell(db, call, a);
  }
  return getAlertTopic(db);
}

/** remove_alert_topic. Nothing changes if there was none. */
export function removeAlertTopic(db: OrgDb, call: OrgCall): ReplyOf<"remove_alert_topic"> {
  const was = topicOf(db, "alert_topic");
  if (was !== undefined) {
    db.run("DELETE FROM alert_topic WHERE one = 1");
    forgetMessages(db);
    db.event(call, "alert_topic.removed", null, { topic: was.topic });
  }
  return { sent_to: null };
}
