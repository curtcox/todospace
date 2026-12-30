// A task as it is reported, split into parts and edited: the input of several operations.
import { ASKS, AWAITED, EVERY, EXTERNAL_REF, CAPABILITY_NAME, shownText, VALUE_CURVE } from "../fields.ts";
import { LONGEST, MOST } from "../limits.ts";
import { s, type Infer } from "../schema.ts";
import { IMPORTANCE } from "../tasks.ts";
import { task, queue, tag } from "./shared.ts";

/** One queue, or left out. */
export const IN_QUEUE = { "queue?": queue };
export const NEW_TASK_FIELDS = {
  "key?": s.str({ minLength: 1, maxLength: 64, description: "A local name, so other tasks in the same call can wait for this one" }),
  title: shownText(LONGEST.title),
  "body?": s.str({ maxLength: LONGEST.body }),
  "queue?": { ...queue, description: "Default: default, or a part's parent's queue" },
  "needs?": s.arr(CAPABILITY_NAME, { maxItems: MOST.needs, description: "Capabilities a worker must offer to be given this task" }),
  "importance?": s.int({ minimum: IMPORTANCE.min, maximum: IMPORTANCE.max }),
  "value_curve?": { ...VALUE_CURVE, description: "How the task's value changes with time; default standard" },
  "not_before?": s.time({ description: "Not ready before then" }),
  "every?": EVERY,
  "est?": s.obj({ p50: s.num({ minimum: 0, maximum: MOST.estimate_h, description: "Hours, as likely over as under" }), "p90?": s.num({ minimum: 0, maximum: MOST.estimate_h, description: "Hours, rarely over; at least p50" }) }),
  "after?": s.arr(s.str({ minLength: 1, maxLength: 80 }), { maxItems: 100, description: "Tasks this one waits for: ids, or keys in the same call" }),
  "after_external?": s.arr(AWAITED, { maxItems: 100, description: "What it waits for outside this organization, each until satisfy_external says it has happened, or, for a task of another organization that you may read, until it is done. For a task of this organization, use after" }),
  "parent?": task,
  "related_to?": task,
  "external?": { ...EXTERNAL_REF, description: "The task's reference outside todospace. report_needed answers one it already has a task for with that task, unchanged, so reporting it again adds nothing" },
  "tags?": s.arr(tag, { maxItems: 20 }),
  "asks?": ASKS,
};
/** All that someone who is no member may say of a task they report: not how much it matters, what waits for it or it for, nor which outside reference is its own (PLAN §2.5). */
export const FROM_OUTSIDERS = ["key", "title", "body", "queue"] as const satisfies readonly (keyof NewTaskInput)[];
/** What edit_task may change: a field left out stays as it is, and null takes away one a task need not have. */
export const EDIT_FIELDS = {
  "title?": NEW_TASK_FIELDS.title,
  "body?": NEW_TASK_FIELDS["body?"],
  ...IN_QUEUE,
  "needs?": NEW_TASK_FIELDS["needs?"],
  "importance?": NEW_TASK_FIELDS["importance?"],
  "value_curve?": VALUE_CURVE,
  "not_before?": s.nullable(NEW_TASK_FIELDS["not_before?"], { description: "Not ready before then; null for no such time" }),
  "every?": s.nullable(EVERY, { description: "How often it repeats, such as 2w; null for a task that does not" }),
  "est?": s.nullable(NEW_TASK_FIELDS["est?"], { description: "Null for no estimate" }),
  "tags?": { ...NEW_TASK_FIELDS["tags?"], description: "All its tags, in place of those it has" },
  "asks?": s.nullable(ASKS, { description: "What it asks whoever does it; null for a task that asks nothing" }),
};
/** A task to create (PLAN §3.4), as report_needed takes it. */
export const NEW_TASK = s.obj(NEW_TASK_FIELDS);
export type NewTaskInput = Infer<typeof NEW_TASK>;
/** A part has a parent, the task it is split from, and is done once with it. */
const { "parent?": _parent, "every?": _every, ...PART_FIELDS } = NEW_TASK_FIELDS;
/** A part of a decomposed task, in report_done. Whether it is as urgent as the task is for whoever splits it to say. */
export const PART = s.obj({
  ...PART_FIELDS,
  "keeps_urgency?": s.bool({ description: "It must be done by the task's deadline, or is as urgent in the way the task's value_curve says. Without it, or a value_curve of its own, the part can wait" }),
});
export type PartInput = Infer<typeof PART>;
