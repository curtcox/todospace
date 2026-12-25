// What a sync does about one thing both the file and todospace say of a task (PLAN §8.9), from what
// each says now and what each said when they last agreed. Pure, checked by cli/test/merge.test.ts.
import { SERVICE_NAME } from "@todospace/spec";
import type { ListedTask } from "./tasklines.ts";

/** Whose word to take where both changed. */
export const SIDES = ["file", SERVICE_NAME] as const;
export type Side = (typeof SIDES)[number];

/** What each says, or said, in Tasklines' terms. */
export interface Both<T> {
  file: T;
  there: T;
}

/** What to do: nothing, take one's word on the other, or ask. */
export type Verdict = "agreed" | Side | "conflict";

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** For what there is one of. With no word on what they last agreed, whatever differs is a conflict. */
export function mergeSingle<T>(now: Both<T>, base: Both<T> | undefined, prefer?: Side): Verdict {
  if (same(now.file, now.there)) return "agreed";
  const [here, there] = base ? [!same(now.file, base.file), !same(now.there, base.there)] : [true, true];
  if (here && there) return prefer ?? "conflict";
  return here ? "file" : there ? "todospace" : "agreed";
}

/** What to add to and take from each side's names. */
export type Changes = Record<Side, { add: string[]; remove: string[] }>;

/** For what there are several of: each addition and removal goes over, so nothing conflicts. The two may differ from the start, and that stays. */
export function mergeSeveral(now: Both<readonly string[]>, base: Both<readonly string[]> | undefined): Changes {
  const over = (from: readonly string[], was: readonly string[], to: readonly string[]) => ({
    add: from.filter((n) => !was.includes(n) && !to.includes(n)),
    remove: was.filter((n) => !from.includes(n) && to.includes(n)),
  });
  if (!base) return { file: { add: [], remove: [] }, todospace: { add: [], remove: [] } };
  return { todospace: over(now.file, base.file, now.there), file: over(now.there, base.there, now.file) };
}

export type Status = ListedTask["status"];
const finished = (s: Status): boolean => s === "done" || s === "cancelled";

/**
 * For how far a task has got. Finished on one side finishes it on the other, unless that side is what
 * they last agreed and the other has opened it again. Whether an unfinished one is in progress is
 * for todospace to say: [/] in the file is no lease.
 */
export function mergeStatus(now: Both<Status>, base: Both<Status> | undefined, prefer?: Side): Verdict {
  if (now.file === now.there) return "agreed";
  const [here, there] = base ? [now.file !== base.file, now.there !== base.there] : [true, true];
  if (finished(now.file) !== finished(now.there)) {
    if (here && there) return finished(now.file) ? "file" : "todospace";
    return here ? "file" : there ? "todospace" : "agreed";
  }
  if (!finished(now.file)) return there && base ? "todospace" : "agreed";
  return mergeSingle(now, base, prefer);
}
