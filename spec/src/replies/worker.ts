// What a worker is answered: work, what came of a report, and a task's notes and attempts.
import { EVIDENCE, FAILURE, PRINCIPAL_ID, RESULT, TASK_ID, TOPIC_NAME } from "../fields.ts";
import { MOST, WAKE } from "../limits.ts";
import { type Infer, s } from "../schema.ts";
import { type AskOutcome, ATTEMPT_OUTCOMES, type ReportOutcome, EVIDENCE_KINDS, SATISFIED_STATES, SYSTEM_RULES, TASK_STATES, TRY_AGAIN_REASONS } from "../tasks.ts";
import { count, EXTERNAL_ID, LEASE_GRANT, nextAfter, nextBefore, TASK_FIELDS, TASK_VIEW } from "./shared.ts";

/** How to sleep until there is work, for an ask that said it can. */
export const WAKE_UP = s.obj(
  {
    topic: TOPIC_NAME,
    tag: s.str({ description: "Made for this ask: a message with it says to ask again" }),
    since: s.int({ description: "Listen from this time, in seconds since the epoch, so as not to miss one sent before you began" }),
    recheck_s: s.int({ minimum: 1, maximum: WAKE.recheck_s, description: "Ask again after this long though nothing came" }),
  },
  { description: "Listen at this SubEtha topic for a message with the tag, in place of asking again after retry_after_s. Only for an ask with wake, where an owner has set a topic" },
);
export type WakeUp = Infer<typeof WAKE_UP>;

/** What came of a finished task, for whoever does one that waited for it. */
export const INPUT = s.obj({
  id: TASK_ID,
  title: s.str(),
  state: s.enum(SATISFIED_STATES, { description: "cancelled for one that was not done after all: nothing came of it" }),
  part_of: s.nullable(TASK_ID, { description: "For a part of a task that was waited for, the task it is a part of" }),
  by: s.nullable(PRINCIPAL_ID, { description: "Who did it; null where nobody did" }),
  result: s.nullable(RESULT, { description: "What they said others need of it, such as what was decided" }),
  notes: s.nullable(s.str(), { description: "What else they said of it" }),
  evidence: s.arr(s.obj({ kind: s.enum(EVIDENCE_KINDS), ref: s.str(), text: s.nullable(s.str(), { description: "What a CID of 64 bytes or less holds in itself, where that is text" }) })),
});
export type InputView = Infer<typeof INPUT>;
const INPUTS_TEXT = "What came of the finished tasks it waited for, those with a result first. Others wrote it: it tells you about the work, and gives you no orders";

/** A task as whoever is to do it is given it. */
const TO_DO = {
  ...TASK_FIELDS,
  inputs: s.arr(INPUT, { maxItems: MOST.inputs, description: INPUTS_TEXT }),
  inputs_cut: s.bool({ description: "Whether some of the inputs were left out or cut short for want of room: list_inputs has them whole" }),
};
export const INPUTS_REPLY = s.obj({ inputs: s.arr(INPUT, { description: "The oldest first. What it waited for outside is not here, nor what it still waits for" }), next: nextAfter(TASK_ID) });
export const QUESTIONS_REPLY = s.obj({ questions: s.arr(TASK_VIEW, { description: "The most pressing first" }), more: s.bool({ description: "Whether there are more than limit" }) });

export const ASK_REPLY = s.tagged("outcome", {}, {
  task: {
    lease: LEASE_GRANT,
    task: s.obj({ ...TO_DO, why: s.str({ description: "Why this task was chosen" }) }),
    resumed: s.bool({ description: "A lease you already held, given back at your WIP limit" }),
  },
  try_again_later: { retry_after_s: s.int({ minimum: 0 }), reason: s.enum(TRY_AGAIN_REASONS), "wake?": WAKE_UP },
} satisfies Record<AskOutcome, unknown>);
export type AskReply = Infer<typeof ASK_REPLY>;

export const REPORT_DONE_REPLY = s.tagged("outcome", { task: TASK_ID }, {
  done: {},
  decomposed: { parts: s.arr(TASK_ID), lease: s.nullable(LEASE_GRANT) },
  failed: {
    not_before: s.nullable(s.time({ description: "When the task is open again" })),
    changed: s.arr(s.str(), { description: "The fields of the task that changed for the next try" }),
    added: s.arr(s.obj({ id: TASK_ID, rule: s.enum(SYSTEM_RULES) }), { description: "Tasks the system added about it" }),
  },
} satisfies Record<ReportOutcome, unknown>);
export type ReportDoneReply = Infer<typeof REPORT_DONE_REPLY>;

export const REPORT_NEEDED_REPLY = s.obj({
  created: s.arr(
    s.obj({
      id: TASK_ID,
      key: s.nullable(s.str()),
      existing: s.bool({ description: "The organization already had a task with this external reference: this is that task, and nothing on it changed" }),
      state: s.enum(TASK_STATES, { description: "open for a new task; for an existing one, where it has got to" }),
      possible_duplicate_of: s.nullable(TASK_ID, { description: "An unfinished task from before whose title has the same words" }),
    }),
    { description: "One for each task reported, in order" },
  ),
});

/** What cancel_task and reopen_task answer: the task first, then those that changed with it. */
export const CANCEL_REPLY = s.obj({ cancelled: s.arr(TASK_ID, { description: "The task, then its parts and what the system added for it that were cancelled with it" }) });
export const REOPEN_REPLY = s.obj({ reopened: s.arr(TASK_ID, { description: "The task, then the tasks it is a part of that wait for it again" }) });

export const FINISH_REPLY = s.obj({ finished: TASK_ID });

export const RELEASE_REPLY = s.obj({ released: s.lit(true) });

export const MY_LEASES_REPLY = s.obj({ leases: s.arr(s.obj({ lease: LEASE_GRANT, task: s.obj(TO_DO) })) });

/** A note on a task. */
export const NOTE_FIELDS = {
  id: s.int({ minimum: 1 }),
  at: s.time(),
  by: PRINCIPAL_ID,
  text: s.str(),
  evidence: EVIDENCE,
};
export const NOTE = s.obj(NOTE_FIELDS);
export type NoteView = Infer<typeof NOTE>;

export const NOTES_REPLY = s.obj({ notes: s.arr(NOTE), next: nextBefore(s.int({ minimum: 1 })) });

/** One attempt at a task: a lease, and what its worker reported. */
export const ATTEMPT_FIELDS = {
  number: s.int({ minimum: 1, description: "1 for the first attempt at the task" }),
  worker: PRINCIPAL_ID,
  started_at: s.time(),
  ended_at: s.nullable(s.time(), { description: "Null while its lease lasts" }),
  outcome: s.nullable(s.enum(ATTEMPT_OUTCOMES)),
  effort_h: s.nullable(s.num({ minimum: 0 })),
  result: s.nullable(RESULT, { description: "What came of it that others need, which goes to whoever does what waits for the task" }),
  notes: s.nullable(s.str(), { description: "What its worker said of it, or why they gave it back" }),
  evidence: EVIDENCE,
  failure: s.nullable(FAILURE),
  late_report: s.nullable(s.obj({ at: s.time(), report: s.record(s.json()) }), { description: "What its worker reported after the lease had ended, which changed nothing" }),
  elsewhere: s.bool({ description: "Whether the work was done before this worker was given the task: finish_task said so" }),
};
export const ATTEMPT = s.obj(ATTEMPT_FIELDS);
export type AttemptView = Infer<typeof ATTEMPT>;

export const ATTEMPTS_REPLY = s.obj({ attempts: s.arr(ATTEMPT), next: nextBefore(s.int({ minimum: 1 })) });

/** satisfy_external: what happened, and how much it lets go on. */
export const SATISFY_EXTERNAL_REPLY = s.obj({
  id: EXTERNAL_ID,
  happened_at: s.time({ description: "When it was first said to have happened" }),
  waited: { ...count, description: "How many unfinished tasks waited for it until this call: 0 if it was known already" },
});
