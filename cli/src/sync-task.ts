// Bringing one task, in the file and in todospace, into step (PLAN §8.9): each field by what changed since
// the two last agreed (merge.ts). It answers what todospace then says, and changes no record itself, so
// that one stopped part way leaves nothing recorded as agreed that did not reach the other side.
import { DEFAULT_VALUE_CURVE, IMPORTANCE, keysOf, type AttemptOutcome, type InputOf, type NewTaskInput, type TaskDetail } from "@todospace/spec";
import { agreedOn, hashOf, type Link, type Said } from "./agreed.ts";
import { changeAfter, changeNeeds, changeTags, setField, setNotes, setStatus, setTitle } from "./edit.ts";
import { today } from "./import.ts";
import { isFinished } from "./map.ts";
import { mergeSeveral, mergeSingle, mergeStatus, type Both, type Changes, type Side, type Status } from "./merge.ts";
import type { Sides } from "./sides.ts";
import type { ListedTask } from "./tasklines.ts";
import { needsIn, tagIn, tagsIn, termsOfTask, type Several, type Single, type Terms } from "./terms.ts";
import { statusOf, type Organization } from "./there.ts";

type Field = keyof Said;
type Edit = Omit<InputOf<"edit_task">, "organization" | "task">;

/** Each thing there is one of: how todospace is given what the file says, and the file what todospace does. */
const SINGLES: { [F in keyof Single]-?: { edit: (sent: NewTaskInput) => Edit; write: (text: string, ref: string, there: Terms) => string } } = {
  title: { edit: (t) => ({ title: t.title }), write: (text, ref, t) => setTitle(text, ref, t.title) },
  body: { edit: (t) => ({ body: t.body ?? "" }), write: (text, ref, t) => setNotes(text, ref, t.body) },
  priority: { edit: (t) => ({ importance: t.importance ?? IMPORTANCE.default }), write: (text, ref, t) => setField(text, ref, "priority", t.priority) },
  due: { edit: (t) => ({ value_curve: t.value_curve ?? DEFAULT_VALUE_CURVE }), write: (text, ref, t) => setField(text, ref, "due", t.due ?? null) },
  start: { edit: (t) => ({ not_before: t.not_before ?? null }), write: (text, ref, t) => setField(text, ref, "start", t.start ?? null) },
  every: { edit: (t) => ({ every: t.every ?? null }), write: (text, ref, t) => setField(text, ref, "every", t.every) },
  est: { edit: (t) => ({ est: t.est ?? null }), write: (text, ref, t) => setField(text, ref, "est", t.est) },
};
/** Each thing there are several of: how the file is changed. */
const SEVERALS: { [F in keyof Several]: typeof changeTags } = { needs: changeNeeds, tags: changeTags, after: changeAfter };
/** Those edit_task takes whole: as the file names one, and them all. */
const LISTS = { needs: { name: (n: string) => n.toLowerCase(), names: needsIn }, tags: { name: tagIn, names: tagsIn } };

/** What one side says of a task, as it is compared and kept. */
export const saidOf = (status: Status, terms: Terms | undefined): Said => ({ status, ...(terms ? { ...terms, body: hashOf(terms.body) } : {}) });

/** One task on both sides. */
export interface Pair {
  ref: string;
  task: TaskDetail;
  line: ListedTask;
  /** What the file says of it, and how it would be reported; neither for one the file has finished. */
  written: Terms | undefined;
  sent: NewTaskInput | undefined;
  link: Link | undefined;
}
/** What it is brought into step among. */
export interface Around {
  org: Organization;
  sides: Sides;
  prefer: Side | undefined;
  /** What the file is called there. */
  source: string;
  ids: ReadonlyMap<string, string>;
  refs: ReadonlyMap<string, string>;
  /** The file's tasks that were not reported. */
  unsent: ReadonlySet<string>;
  /** The unfinished ones that stay in the file. */
  staying: ReadonlySet<string>;
  /** Whether notes go over. */
  notes: boolean;
}
/** What came of it. */
export interface Outcome {
  /** What todospace now says, but for what is open, of which it is what was agreed before. */
  there: Said;
  /** What is still to settle: nothing new is agreed of it. */
  open: Set<Field>;
  /** Whether the fields were compared. If not, what was agreed of them stays. */
  compared: boolean;
  /** What todospace is still to be told it is, done or cancelled. */
  finish: Exclude<Status, "open" | "active"> | null;
  /** Whether another pass has more to compare. */
  again: boolean;
}

/** What the steps below work on. */
interface Step extends Pair, Around {
  call: { organization: string; task: string };
  open: Set<Field>;
}
/** Something is still to settle, told of with why unless it has been. */
function leave({ sides, ref, open }: Step, field: Field, why?: string): void {
  open.add(field);
  if (why !== undefined) sides.leave(ref, why);
}

export async function bringIntoStep(pair: Pair, around: Around): Promise<Outcome> {
  const { task, written, sent, link } = pair;
  const step: Step = { ...pair, ...around, call: { organization: around.org.organization, task: task.id }, open: new Set() };
  const state = statusOf(task);
  const { status, finish, again } = await settleStatus(step, state);
  const outcome = { open: step.open, finish, again };
  if (isFinished({ status: state }) || written === undefined || sent === undefined) return { ...outcome, compared: false, there: agreedOn(link?.there, { status }, step.open) };

  const terms = termsOfTask(task, (id) => around.refs.get(id));
  const edits = mergeSingles(step, written, terms, sent);
  const lists = await mergeSeverals(step, written, terms, edits);
  const took = await sendEdits(step, edits);
  const now = { ...saidOf(status, terms), ...lists, ...Object.fromEntries(Object.entries(saidOf(status, written)).filter(([f]) => Object.hasOwn(SINGLES, f) && took.has(f))) };
  return { ...outcome, compared: true, there: agreedOn(link?.there, now, step.open) };
}

/** How far it has got: what todospace then has it as, and what it is still to be told. */
async function settleStatus(step: Step, there: Status): Promise<Pick<Outcome, "finish" | "again"> & { status: Status }> {
  const { ref, line, link, prefer, sides, org, source, call } = step;
  const file = line.status;
  const was: Both<Status> | undefined = link?.file.status && link.there.status ? { file: link.file.status, there: link.there.status } : undefined;
  const settled = { status: there, finish: null, again: false };
  switch (mergeStatus({ file, there }, was, prefer)) {
    case "agreed":
      return settled;
    case "conflict":
      leave(step, "status", `${file} in the file, and ${there} in todospace: settle it, or say --prefer`);
      return settled;
    case "todospace":
      if (await mark(step, there)) return { ...settled, again: isFinished({ status: file }) };
      leave(step, "status");
      return settled;
    case "file":
      if (file === "done" || file === "cancelled") {
        // Until it is.
        leave(step, "status");
        return { ...settled, finish: file };
      }
      if (await sides.push(ref, "opened again", () => org.client.call("reopen_task", { ...call, reason: `Open in ${source}` }))) return { ...settled, status: "open", again: true };
      leave(step, "status");
      return settled;
  }
}

/** Mark the file's task as todospace has it, saying of one done when, and what its worker said. */
async function mark({ ref, sides, org, call }: Step, status: Status): Promise<boolean> {
  let on = today();
  let said = "";
  if (status === "done") {
    const { attempts } = await org.client.call("list_attempts", call);
    const last = attempts.find((a) => a.outcome === ("done" satisfies AttemptOutcome));
    if (last?.ended_at) on = last.ended_at.slice(0, 10);
    said = [last?.result?.choice ?? "", last?.result?.text ?? "", last?.notes ?? "", (last?.evidence ?? []).map((e) => `${e.kind} ${e.ref}`).join(", ")].filter((x) => x !== "").join("\n");
  }
  return sides.write(ref, status, (text) => {
    const marked = setStatus(text, ref, status, on);
    return said === "" ? marked : setNotes(marked, ref, `Done: ${said}`, { add: true });
  });
}

/** Take to the file what changed there. Answers the edits that take there what changed in the file. */
function mergeSingles(step: Step, written: Terms, terms: Terms, sent: NewTaskInput): Map<Field, Edit> {
  const { ref, link, prefer, sides } = step;
  const edits = new Map<Field, Edit>();
  const [file, there] = [saidOf("open", written), saidOf("open", terms)];
  for (const field of keysOf(SINGLES)) {
    const was = { file: link?.file[field], there: link?.there[field] };
    const { edit, write } = SINGLES[field];
    if (field === "body" && !step.notes) {
      leave(step, field);
      continue;
    }
    if (there[field] === undefined) {
      // Todospace has one, such as a window, that the file can't say.
      if (was.file === undefined || was.file === file[field]) continue;
      if (prefer === "file") edits.set(field, edit(sent));
      else leave(step, field, `its ${field} changed in the file, but what todospace has is more than Tasklines can say: settle it there, or say --prefer file`);
      continue;
    }
    const isText = field === "body";
    const says = (t: Terms) => String(t[field] ?? "none");
    switch (mergeSingle<unknown>({ file: file[field], there: there[field] }, was.file === undefined || was.there === undefined ? undefined : was, prefer)) {
      case "agreed":
        break;
      case "conflict":
        leave(step, field, `its ${field} is ${isText ? "changed in both" : `“${says(written)}” in the file, and “${says(terms)}” in todospace`}: settle it, or say --prefer`);
        break;
      case "file":
        edits.set(field, edit(sent));
        break;
      case "todospace":
        if (!sides.write(ref, isText ? "changed its notes" : `${field} ${says(terms)}`, (text) => write(text, ref, terms))) leave(step, field);
    }
  }
  return edits;
}

/** Take each name added or taken away to the other side, adding to edits those edit_task takes. Answers what todospace then has. */
async function mergeSeverals(step: Step, written: Terms, terms: Terms, edits: Map<Field, Edit>): Promise<Several> {
  const { ref, task, link, sides } = step;
  const now: Several = { needs: terms.needs, tags: terms.tags, after: terms.after };
  for (const field of keysOf(SEVERALS)) {
    const was = { file: link?.file[field], there: link?.there[field] };
    const { file, todospace } = mergeSeveral({ file: written[field], there: terms[field] }, was.file && was.there ? { file: was.file, there: was.there } : undefined);
    if (file.add.length + file.remove.length > 0) {
      const what = [field, ...file.add.map((n) => `+${n}`), ...file.remove.map((n) => `-${n}`)].join(" ");
      if (!sides.write(ref, what, (text) => SEVERALS[field](text, ref, file.add, file.remove))) leave(step, field);
    }
    if (todospace.add.length + todospace.remove.length === 0) continue;
    if (field === "after") now.after = await sendEdges(step, terms.after, todospace);
    else {
      const { name, names } = LISTS[field];
      const whole = [...task[field].filter((n) => !todospace.remove.includes(name(n))), ...todospace.add];
      edits.set(field, { [field]: whole });
      now[field] = names(whole);
    }
  }
  return now;
}

/** Tell todospace what it waits for, and no longer does. Answers what it then waits for. */
async function sendEdges(step: Step, before: readonly string[], { add, remove }: Changes[Side]): Promise<string[]> {
  const { ref, ids, unsent, staying, sides, org, call } = step;
  const now = new Set(before);
  for (const on of add) {
    const after = ids.get(on);
    if (after === undefined) {
      // Told of already, and to be said once it is reported. Any other was finished before todospace heard of it.
      if (staying.has(on)) leave(step, "after", `waits for ${on}, which stays in the file, and todospace can't know: let it stay too, or not wait`);
      else if (unsent.has(on)) leave(step, "after");
    } else if (await sides.push(ref, `waits for ${on}`, () => org.client.call("add_edge", { ...call, after }))) now.add(on);
    else leave(step, "after");
  }
  for (const on of remove) {
    const after = ids.get(on);
    if (after === undefined) continue;
    if (await sides.push(ref, `no longer waits for ${on}`, () => org.client.call("remove_edge", { ...call, after }))) now.delete(on);
    else leave(step, "after");
  }
  return [...now].sort();
}

/** Send the edits, at once if todospace takes them so. Answers the fields it took. */
async function sendEdits(step: Step, edits: ReadonlyMap<Field, Edit>): Promise<ReadonlySet<string>> {
  const { ref, sides, org, call } = step;
  const fields = [...edits.keys()];
  const push = (some: readonly Field[], quiet: boolean) =>
    sides.push(ref, `changed ${some.join(", ")}`, () => org.client.call("edit_task", { ...call, ...some.reduce<Edit>((all, f) => ({ ...all, ...edits.get(f) }), {}) }), { quiet });
  if (fields.length === 0) return new Set();
  if (await push(fields, fields.length > 1)) return new Set(fields);
  const took = new Set<Field>();
  // One refused, such as for a task a worker holds, does not hold back the others.
  if (fields.length > 1) for (const f of fields) if (await push([f], false)) took.add(f);
  for (const f of fields) if (!took.has(f)) leave(step, f);
  return took;
}
