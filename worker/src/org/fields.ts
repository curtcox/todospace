// The fields of a task that its reporter gives and may change later, and the columns that hold
// them: written the same way when a task is reported (adding.ts) and when it is edited (upkeep.ts).
import { DEFAULT_QUEUE, DEFAULT_VALUE_CURVE, IMPORTANCE, capabilitySignature, type NewTaskInput, type ValueCurve } from "@todospace/spec";
import { titleKey } from "../analysis/words.ts";
import { requireInOrder } from "../errors.ts";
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
  est: { p50: number; p90?: number } | null;
  tags: readonly string[];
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
  est: t.est ?? null,
  tags: t.tags ?? [],
});

/** The columns of tasks that hold them, those worked out from them included. */
export const columnsOf = (f: TaskFields) => ({
  title: f.title,
  title_key: titleKey(f.title),
  body: f.body,
  queue: f.queue,
  needs: capabilitySignature(f.needs),
  importance: f.importance,
  value_curve_json: JSON.stringify(f.value_curve),
  due: dueOf(f.value_curve),
  not_before: f.not_before,
  est_p50_h: f.est?.p50 ?? null,
  est_p90_h: f.est?.p90 ?? null,
  tags_json: JSON.stringify(f.tags),
});

/** Refuse a task whose estimate or window is the wrong way round, which its schema can't say. The message names each field after the prefix. */
export function requireSound({ est, value_curve: curve }: { est?: TaskFields["est"]; value_curve?: NewTaskInput["value_curve"] }, prefix = ""): void {
  if (est?.p90 !== undefined) requireInOrder([`${prefix}est.p50`, est.p50], [`${prefix}est.p90`, est.p90]);
  if (curve?.kind === "window") requireInOrder([`${prefix}value_curve.from`, Date.parse(curve.from)], [`${prefix}value_curve.until`, Date.parse(curve.until)]);
}
