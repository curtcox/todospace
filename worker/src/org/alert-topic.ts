// The SubEtha topic an organization's alerts are sent to (PLAN §5.10), which an owner sets.
import { MOST, type AlertTopicView, type InputOf, type ReplyOf } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { iso } from "../time.ts";
import { alertsNow } from "./alerts.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { alertTopic, forgetMessages, retryMessages, tell } from "./telling.ts";

/** Where alerts are sent; null if nowhere. */
export function sentTo(db: OrgDb): AlertTopicView | null {
  const t = alertTopic(db);
  if (t === undefined) return null;
  const problem = t.problem === null || t.problem_at === null ? null : { message: t.problem, at: iso(t.problem_at) };
  return { topic: t.topic, ids_only: t.ids_only === 1, set_by: t.set_by, set_at: iso(t.set_at), problem };
}

/** get_alert_topic */
export const getAlertTopic = (db: OrgDb): ReplyOf<"get_alert_topic"> => ({ sent_to: sentTo(db) });

/** set_alert_topic. The Worker has tried the token, and sealed it (worker/src/ops/alerts.ts). */
export function setAlertTopic(db: OrgDb, call: OrgCall, { topic, token, ids_only = false }: InputOf<"set_alert_topic">): ReplyOf<"set_alert_topic"> {
  const was = alertTopic(db);
  const same = was?.topic === topic;
  const sealed = token ?? (same ? was.token_sealed : undefined);
  if (sealed === undefined) throw new ApiError("conflict", `sending to ${topic} needs a token of its owner's`, { reason: "token_needed" });
  db.run("INSERT OR REPLACE INTO alert_topic (one, topic, token_sealed, ids_only, set_by, set_at) VALUES (1, ?, ?, ?, ?, ?)", topic, sealed, Number(ids_only), call.actor, call.now);
  db.event(call, "alert_topic.set", null, { topic, ids_only });
  if (same) retryMessages(db, call.now);
  else {
    forgetMessages(db);
    for (const a of alertsNow(db, MOST.alerts_sent)) if (a.state === "open") tell(db, call, a);
  }
  return getAlertTopic(db);
}

/** remove_alert_topic. Nothing changes if there was none. */
export function removeAlertTopic(db: OrgDb, call: OrgCall): ReplyOf<"remove_alert_topic"> {
  const was = alertTopic(db);
  if (was !== undefined) {
    db.run("DELETE FROM alert_topic WHERE one = 1");
    forgetMessages(db);
    db.event(call, "alert_topic.removed", null, { topic: was.topic });
  }
  return { sent_to: null };
}
