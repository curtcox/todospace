// Which state a task may go to from each (PLAN §2.2), and what each change brings with it. The
// organization's tables are changed so by worker/src/org/state.ts, and by nothing else.
import { isSatisfied, type EventType, type TaskState } from "@todospace/spec";

interface Declared {
  /** The event that says so. A lease's start and end have events of their own. */
  event?: EventType;
  /** What the task waits for has another number of open tasks waiting for it, so its score is worked out again. */
  rescores?: true;
}

const ACCEPTED = { event: "task.accepted" } as const satisfies Declared;
const DONE = { event: "task.done" } as const satisfies Declared;
const SPLIT = { event: "task.decomposed" } as const satisfies Declared;
const CANCELLED = { event: "task.cancelled", rescores: true } as const satisfies Declared;
const AGAIN = { event: "task.reopened", rescores: true } as const satisfies Declared;

/** What an outsider reported waits in reported to be accepted; any other task is open at once. Nothing is in failed yet: a failed attempt leaves its task open. */
const CHANGES: Record<TaskState, Partial<Record<TaskState, Declared>>> = {
  reported: { open: ACCEPTED, cancelled: CANCELLED },
  open: { leased: {}, decomposed: SPLIT, cancelled: CANCELLED },
  leased: { open: {}, done: DONE, decomposed: SPLIT, cancelled: CANCELLED },
  // Done once its parts are.
  decomposed: { done: DONE, cancelled: CANCELLED },
  failed: {},
  // Decomposed again once a part is opened again.
  done: { open: AGAIN, decomposed: AGAIN },
  cancelled: { open: AGAIN, decomposed: AGAIN },
};

export interface StateChange {
  event: EventType | null;
  rescores: boolean;
  /** Tasks waiting for it wait for one fewer thing (-1), or one more, and so with the unfinished parts of the task it is a part of. */
  unfinished: -1 | 0 | 1;
}

/** What comes of a task going from one state to another; null when it may not. */
export function stateChange(from: TaskState, to: TaskState): StateChange | null {
  const declared = CHANGES[from][to];
  if (declared === undefined) return null;
  const finishes = isSatisfied(to);
  return { event: declared.event ?? null, rescores: declared.rescores ?? false, unfinished: finishes === isSatisfied(from) ? 0 : finishes ? -1 : 1 };
}
