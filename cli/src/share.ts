// What of a Tasklines file may leave it (PLAN §8.9), for a file with tasks its organization is not to see.
// --only names the tag of those that go: one without it stays, so a new task goes nowhere until someone
// tags it. --no-notes keeps every task's notes in the file.
import { BadFlags, bareFlag, textFlag, type parseFlags } from "./flags.ts";
import { refsIn, type MappedTask } from "./map.ts";
import type { Agreed } from "./agreed.ts";
import type { TaskList } from "./tasklines.ts";
import { tagIn, tagsIn } from "./terms.ts";

export const SHARE_FLAGS = ["only", "no_notes"];
export const SHARE_USAGE = [
  "  --only     Send only the tasks with this tag, and nothing of the others. One that waits for another stays with it",
  "  --no-notes Send no task's notes",
];

export interface Share {
  /** The tag of the tasks that go, without its #. Undefined when all do. */
  only: string | undefined;
  /** Whether their notes go too. */
  notes: boolean;
}

export function shareOf(flags: ReturnType<typeof parseFlags>["flags"]): Share {
  const only = textFlag(flags, "only");
  if (only !== undefined && tagsIn([only]).length === 0) throw new BadFlags(`--only takes a tag, not ${only}`);
  return { only: only === undefined ? undefined : tagIn(only), notes: !bareFlag(flags, "no_notes") };
}

/** Keep in the record what stays in the file. Throws for a sync that would send more than the last: a flag forgotten once can't be taken back. */
export function keepShare(agreed: Agreed, { only, notes }: Share, record: string): void {
  const was = [...(agreed.only === undefined ? [] : [`--only ${agreed.only}`]), ...(agreed.no_notes ? ["--no-notes"] : [])];
  if ((agreed.only !== undefined && agreed.only !== only) || (agreed.no_notes && notes)) throw new BadFlags(`the last sync had ${was.join(" ")}, and this one would send more: give the same, or to send more, take only and no_notes out of ${record}`);
  if (only !== undefined) agreed.only = only;
  if (!notes) agreed.no_notes = true;
}

/** The id of a task that came from todospace, by its ref: the file has it under that. */
export const idIn = (ref: string): string | undefined => /^\^(tsk_[0-9A-Za-z_-]+)$/.exec(ref)?.[1];

/** The refs of the tasks, finished or not, that stay in the file. One that came from todospace is there already. */
export function stayingIn(list: TaskList, { only }: Share): ReadonlySet<string> {
  const refs = refsIn(list);
  const staying = only === undefined ? [] : list.tasks.filter((t) => !t.tags.includes(only));
  return new Set(staying.map((t) => refs.get(t.id) ?? t.id).filter((ref) => idIn(ref) === undefined));
}

/** A task as it goes. */
export function asShared<T extends Pick<MappedTask, "task">>(t: T, { notes }: Share): T {
  if (notes) return t;
  const { body: _, ...task } = t.task;
  return { ...t, task };
}
