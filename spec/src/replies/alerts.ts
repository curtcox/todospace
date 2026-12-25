// What is found wrong, who is told of it and how, and the daily digest.
import { ALERT_ID, PRINCIPAL_ID, TOPIC_NAME } from "../fields.ts";
import { DIGESTS } from "../limits.ts";
import { type Infer, s } from "../schema.ts";
import { ALERT_SEVERITIES, ALERT_STATES, DETECTOR_SUBJECTS, DETECTORS, OPEN_VIEWS } from "../tasks.ts";
import { count, doneBy, HOLDS_UP, nextAfter, nextBefore, TASK_NAME } from "./shared.ts";

/** Which detectors are about what. */
const subjectsText = (): string => {
  const about = (what: "task" | "queue" | "worker"): string => DETECTORS.filter((d) => DETECTOR_SUBJECTS[d] === what).join(", ");
  return `What it is about: a task for ${about("task")}; a queue for ${about("queue")}; a worker for ${about("worker")}; what the tasks need, comma-separated, for unassignable. Null for the others`;
};

/** What a detector finds wrong. */
const FINDING = {
  detector: s.enum(DETECTORS),
  severity: s.enum(ALERT_SEVERITIES),
  subject: s.nullable(s.str(), { description: subjectsText() }),
  explanation: s.str(),
};
export const FINDING_VIEW = s.obj(FINDING);
export type Finding = Infer<typeof FINDING_VIEW>;

export const ALERT = s.obj({
  id: ALERT_ID,
  ...FINDING,
  state: s.enum(ALERT_STATES, { description: "resolved once it is no longer so; open again if it comes back" }),
  first_seen: s.time({ description: "When it was last found after not being so" }),
  last_seen: s.time(),
  times: s.int({ minimum: 1, description: "How many times it has come up" }),
  muted_until: s.nullable(s.time()),
});
export type AlertView = Infer<typeof ALERT>;
export const ALERTS_REPLY = s.obj({ alerts: s.arr(ALERT, { description: "Newest first" }), next: nextAfter(ALERT_ID) });

/** A topic at SubEtha that an owner set. The token it is used with is never shown. */
const TOPIC_FIELDS = {
  topic: TOPIC_NAME,
  set_by: PRINCIPAL_ID,
  set_at: s.time(),
  problem: s.nullable(s.obj({ message: s.str(), at: s.time() }), { description: "Why the last message could not be sent, or asked about; null once one is" }),
};
/** Where alerts are sent (PLAN §5.10). */
const ALERT_TOPIC = s.obj({
  ...TOPIC_FIELDS,
  ids_only: s.bool({ description: "Whether messages say what kind of thing is wrong and about which task, and no titles or names" }),
});
export type AlertTopicView = Infer<typeof ALERT_TOPIC>;
export const ALERT_TOPIC_OR_NONE = s.nullable(ALERT_TOPIC, { description: "Null while alerts are sent nowhere" });
export const ALERT_TOPIC_REPLY = s.obj({ sent_to: ALERT_TOPIC_OR_NONE });

/** Where idle workers are woken from (PLAN §8.6). */
const WAKE_TOPIC = s.obj(TOPIC_FIELDS);
export type WakeTopicView = Infer<typeof WAKE_TOPIC>;
export const WAKE_TOPIC_OR_NONE = s.nullable(WAKE_TOPIC, { description: "Null while idle workers are not woken, and ask again" });
export const WAKE_TOPIC_REPLY = s.obj({ sent_to: WAKE_TOPIC_OR_NONE });

/** What an organization came to since the digest before (PLAN §5.10), as it was when the digest was made. */
export const DIGEST = s.obj({
  from: s.time({ description: "The end of the digest before, or a day before this one" }),
  until: s.time({ description: "When it was made" }),
  reported: count,
  done: count,
  reopened: count,
  cancelled: count,
  failed: s.int({ minimum: 0, description: "Attempts that failed, or that nobody finished in time" }),
  tasks_done: s.arr(s.obj(TASK_NAME), { description: "What was done, the most important first; at most 20" }),
  open: s.keyed(OPEN_VIEWS, count, { description: "Open tasks at its end" }),
  leased: s.int({ minimum: 0, description: "Tasks workers held at its end" }),
  holding_up: s.arr(s.obj({ ...TASK_NAME, holds_up: HOLDS_UP }), { description: "What held up the most work; at most 3" }),
  alerts: s.arr(s.obj({ id: ALERT_ID, ...FINDING, first_seen: s.time() }), { description: "What was wrong at its end and not muted, the newest first; at most 20" }),
  done_by: doneBy("When all the work there was would be done, by a forecast made then. Null when nothing was left, or nobody could say"),
  faults: s.arr(s.str(), { description: "What checking every task found wrong in how todospace keeps count of them, which is for whoever runs the instance to put right; at most 20. There should be none" }),
});
export type Digest = Infer<typeof DIGEST>;
export const SYSTEM_RUN_REPLY = s.obj({ already: s.bool({ description: `Whether there was a digest less than ${String(DIGESTS.every_h)} hours old, which this is: nothing was done` }), digest: DIGEST });
export const DIGESTS_REPLY = s.obj({ digests: s.arr(DIGEST, { description: "Newest first" }), next: nextBefore(s.time()) });
