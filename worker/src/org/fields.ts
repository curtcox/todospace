// The fields of a task that its reporter gives and may change later, and the columns that hold
// them: written the same way when a task is reported (adding.ts) and when it is edited (upkeep.ts).
import { DEFAULT_QUEUE, DEFAULT_VALUE_CURVE, IMPORTANCE, capabilitySignature, type Asks, type NewTaskInput, type TaskDetail, type ValueCurve } from "@todospace/spec";
import { markerIn } from "../analysis/markers.ts";
import { titleKey } from "../analysis/words.ts";
import { ApiError, requireInOrder } from "../errors.ts";
import { dueOf } from "./texts.ts";

/** Every such field, with its value. Times are ms. */
export interface TaskFields {
  title: string;
  body: string;
  queue: string;
  needs: readonly string[];
  importance: number;
  value_curve: ValueCurve;
  not_before: number | null;
  /** How often it repeats. */
  every: string | null;
  est: { p50: number; p90?: number } | null;
  tags: readonly string[];
  /** What it asks whoever does it. */
  asks: Asks | null;
}

/** What a reporter gave, with the defaults for the rest. */
export const withDefaults = (t: Partial<TaskFields> & { title: string }): TaskFields => ({
  title: t.title,
  body: t.body ?? "",
  queue: t.queue ?? DEFAULT_QUEUE,
  needs: t.needs ?? [],
  importance: t.importance ?? IMPORTANCE.default,
  value_curve: t.value_curve ?? DEFAULT_VALUE_CURVE,
  not_before: t.not_before ?? null,
  every: t.every ?? null,
  est: t.est ?? null,
  tags: t.tags ?? [],
  asks: t.asks ?? null,
});

/** Those of a task as get_task shows it. */
export const fieldsOf = ({ title, body, queue, needs, importance, value_curve, not_before, every, est, tags, asks }: TaskDetail): TaskFields => ({
  title,
  body,
  queue,
  needs,
  importance,
  value_curve,
  not_before: not_before === null ? null : Date.parse(not_before),
  every,
  est: est && { p50: est.p50_h, ...(est.p90_h === null ? {} : { p90: est.p90_h }) },
  tags,
  asks,
});

/** The columns of tasks that hold them, those worked out from them included. */
export const columnsOf = (f: TaskFields) => ({
  title: f.title,
  title_key: titleKey(f.title),
  body: f.body,
  steering: markerIn(`${f.title}\n${f.body}`),
  queue: f.queue,
  needs: capabilitySignature(f.needs),
  importance: f.importance,
  value_curve_json: JSON.stringify(f.value_curve),
  due: dueOf(f.value_curve),
  not_before: f.not_before,
  every: f.every,
  est_p50_h: f.est?.p50 ?? null,
  est_p90_h: f.est?.p90 ?? null,
  tags_json: JSON.stringify(f.tags),
  asks_json: f.asks === null ? null : JSON.stringify(f.asks),
});

/** Refuse a task whose estimate or window is the wrong way round, or that gives one answer twice to choose from, which its schema can't say. The message names each field after the prefix. */
export function requireSound({ est, value_curve: curve, asks }: { est?: TaskFields["est"]; value_curve?: NewTaskInput["value_curve"]; asks?: Asks | null }, prefix = ""): void {
  if (est?.p90 !== undefined) requireInOrder([`${prefix}est.p50`, est.p50], [`${prefix}est.p90`, est.p90]);
  if (curve?.kind === "window") requireInOrder([`${prefix}value_curve.from`, Date.parse(curve.from)], [`${prefix}value_curve.until`, Date.parse(curve.until)]);
  const twice = asks?.choices?.find((c, i, all) => all.indexOf(c) !== i);
  if (twice !== undefined) throw new ApiError("validation_failed", `${prefix}asks.choices: ${twice} is there twice`, { reason: "duplicate_choice", choice: twice });
}
