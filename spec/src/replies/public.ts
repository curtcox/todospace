// What anyone may read of a public organization (PLAN §2.5): written out by itself, not taken from what
// members are shown, so that a field added for them is never shown to everyone by it.
import { ORGANIZATION_ID, TASK_ID, queueName } from "../fields.ts";
import { PUBLIC_PAGE_HOLDS as HOLDS } from "../limits.ts";
import { type Infer, s } from "../schema.ts";
import { OPEN_VIEWS, TASK_STATES, type TaskState } from "../tasks.ts";
import { count, doneBy } from "./shared.ts";

/** The states of the tasks on it: no member vouches yet for one that is only reported, and one cancelled is nobody's business. */
const SHOWN = { reported: false, open: true, leased: true, decomposed: true, done: true, failed: false, cancelled: false } as const satisfies Record<TaskState, boolean>;
type PublicState = { [S in TaskState]: (typeof SHOWN)[S] extends true ? S : never }[TaskState];
const isShown = (state: TaskState): state is PublicState => SHOWN[state];

const PUBLIC_TASK = s.obj({
  id: TASK_ID,
  queue: queueName(),
  title: s.str(),
  body: s.str({ description: "Empty when cut is true" }),
  cut: s.bool({ description: "Whether its body is left out, since the page would be too long with it" }),
  state: s.enum(TASK_STATES.filter(isShown)),
  view: s.nullable(s.enum(OPEN_VIEWS), { description: "For an open task, whether it can be given out" }),
  after: s.arr(TASK_ID, { description: `Tasks it was said to wait for, finished or not: the first ${String(HOLDS.after)}` }),
  done_at: s.nullable(s.time()),
});
export type PublicTask = Infer<typeof PUBLIC_TASK>;

/** The copy kept of it. */
export const PUBLIC_PAGE = s.obj({
  made_at: s.time({ description: "When this was so. It is made again some minutes after a change" }),
  totals: s.obj({ open: count, leased: count, decomposed: count, done_lately: { ...count, description: `Done in the last ${String(HOLDS.days)} days` } }),
  done_by: doneBy("When all of it will be done, by the chances of it; null when there is nothing to go by"),
  unfinished: s.arr(PUBLIC_TASK, { description: `The latest ${String(HOLDS.unfinished)}` }),
  finished: s.arr(PUBLIC_TASK, { description: `The latest ${String(HOLDS.finished)} done in the last ${String(HOLDS.days)} days, the last first` }),
  takes_reports: s.arr(queueName(), { description: "The queues to which anyone signed in may report work, with report_needed" }),
});
export type PublicPage = Infer<typeof PUBLIC_PAGE>;

export const PUBLIC_PAGE_REPLY = s.obj({ id: ORGANIZATION_ID, name: s.str(), page: s.nullable(PUBLIC_PAGE, { description: "Null for the first minute or so" }) });
