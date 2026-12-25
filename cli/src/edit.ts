// Changing one task in a Tasklines file's text (PLAN §8.9), and nothing else in it. As in Todo, whose
// editor this uses, the text is read again after each change, which is refused unless that task reads
// as asked and every other as it did.
import { keysOf } from "@todospace/spec";
import { addMarkdownTask, field, type Edit } from "../vendor/todo-v0.1.0/src/formats/markdown/edit.js";
import { refsIn } from "./map.ts";
import type { Status } from "./merge.ts";
import { ANY_DAY, readTasklines, type ListedTask, type TaskList } from "./tasklines.ts";
import { notesRead, quoted, sayNotes, sayTitle, wordsOf, type Terms } from "./terms.ts";

/** A change the text can't take. */
export class CannotWrite extends Error {}

const read = (src: string): TaskList => readTasklines(src, ANY_DAY);

/** A task but for where it is, naming others by ref. */
function plain(t: ListedTask, { sections }: TaskList, refs: ReadonlyMap<string, string>) {
  const { title, notes, status, created, start, due, done, priority, estimate, recurrence, needs, gives, assignees, tags, images, missing } = t;
  return {
    title, notes, status, created, start, due, done, priority, estimate, recurrence, gives, assignees, images, missing,
    needs: [...needs].sort(),
    tags: [...tags].sort(),
    section: sections[t.section ?? -1]?.title ?? null,
    parent: t.parent === null ? null : (refs.get(t.parent) ?? null),
    dependsOn: t.dependsOn.map(({ id, lag }) => `${refs.get(id) ?? id} ${String(lag)}`).sort(),
  };
}
type Plain = ReturnType<typeof plain>;

/** Everything in a text, its tasks by ref. */
function contents(src: string) {
  const list = read(src);
  const refs = refsIn(list);
  return { list, refs, rest: JSON.stringify([list.sections.map((s) => [s.title, s.level]), list.people.map(({ key, title, can }) => [key, title, can])]), tasks: new Map(list.tasks.map((t) => [refs.get(t.id) ?? t.id, plain(t, list, refs)])) };
}

function applied(src: string, edits: readonly Edit[]): string {
  return [...edits].sort((a, b) => b.from - a.from).reduce((text, { from, to, text: put }) => text.slice(0, from) + put + text.slice(to), src);
}

/** The text with these edits, if they make the one task (now called ref) read as wanted, and change no other. */
function changed(src: string, was: string | null, ref: string, edits: readonly Edit[], wanted: Partial<Plain>): string {
  const after = applied(src, edits);
  const before = contents(src);
  let now: ReturnType<typeof contents>;
  try {
    now = contents(after);
  } catch (e) {
    throw new CannotWrite(e instanceof Error ? e.message : String(e));
  }
  const renamed = (text: string) => (was === null || was === ref ? text : text.replaceAll(JSON.stringify(was).slice(1, -1), JSON.stringify(ref).slice(1, -1)));
  const others = (c: typeof before, but: string | null) => JSON.stringify([c.rest, [...c.tasks].filter(([r]) => r !== but)]);
  if (renamed(others(before, was)) !== others(now, ref)) throw new CannotWrite("it would change more of the file than this task");
  const task = now.tasks.get(ref);
  const then = was === null ? task : before.tasks.get(was);
  const differ = task && then && keysOf(task).find((k) => JSON.stringify(task[k]) !== JSON.stringify({ ...then, ...wanted }[k]));
  if (task === undefined || differ !== undefined) throw new CannotWrite(`its ${differ ?? "line"} would not read as asked`);
  return after;
}

function find(src: string, ref: string): { list: TaskList; refs: ReadonlyMap<string, string>; task: ListedTask } {
  const list = read(src);
  const refs = refsIn(list);
  const task = list.tasks.find((t) => refs.get(t.id) === ref);
  if (task === undefined) throw new CannotWrite("it is not in the file");
  return { list, refs, task };
}

/** Give a task with no ^id one. */
export function nameTask(src: string, ref: string, key: string): string {
  const { task } = find(src, ref);
  return changed(src, ref, `^${key}`, [{ from: task.source.end, to: task.source.end, text: ` ^${key}` }], {});
}

const BOX = { open: " ", active: "/", done: "x", cancelled: "-" } as const;
/** A status, and the field that says since when. */
const DONE = "done" satisfies Status;
/** Mark a task, with the day it was done if it is. */
export function setStatus(src: string, ref: string, status: ListedTask["status"], on: string | null): string {
  const { source } = find(src, ref).task;
  const done = status === DONE ? on : null;
  return changed(src, ref, ref, [{ from: source.box, to: source.box + 1, text: BOX[status] }, ...field(src, source, DONE, done, `${DONE}:`)], { status, done });
}

export function setTitle(src: string, ref: string, title: string): string {
  const { source } = find(src, ref).task;
  const from = source.from + (/^\[.\][ \t]*/u.exec(src.slice(source.from))?.[0].length ?? 0);
  return changed(src, ref, ref, [{ from, to: source.titleEnd, text: sayTitle(title) }], { title });
}

/** What Todo calls each. */
const PROPERTY = { due: "due", start: "start", every: "recurrence", est: "estimate", priority: "priority" } as const satisfies Record<string, keyof Plain>;
/** Set, or with null take away, one of the fields a task has one of. */
export function setField(src: string, ref: string, ...[name, value]: ["due" | "start" | "every", string | null] | ["est", number | null] | ["priority", "high" | "low" | null]): string {
  const { source } = find(src, ref).task;
  const mark = name === "priority" ? "!" : `${name}:`;
  const text = typeof value === "number" ? `${String(value)}h` : value;
  return changed(src, ref, ref, field(src, source, name, text, mark), { [PROPERTY[name]]: value });
}

export function changeTags(src: string, ref: string, add: readonly string[], remove: readonly string[]): string {
  const { task } = find(src, ref);
  const edits = [...remove.flatMap((t) => field(src, task.source, `#${t}`, null, "")), ...(add.length > 0 ? [{ from: task.source.end, to: task.source.end, text: add.map((t) => ` #${t}`).join("") }] : [])];
  return changed(src, ref, ref, edits, { tags: [...task.tags.filter((t) => !remove.includes(t)), ...add].sort() });
}

/** The items of a list field as they are written, those to stay. */
function staying(src: string, { source }: ListedTask, name: string, stays: (item: string) => boolean): string[] {
  const span = source.fields[name];
  const items = span === undefined ? [] : [...src.slice(span.from + name.length + 1, span.to).matchAll(/(?:"[^"]*"|[^,"])+/g)].map(([item]) => item.trim());
  return items.filter(stays);
}

export function changeNeeds(src: string, ref: string, add: readonly string[], remove: readonly string[]): string {
  const { task } = find(src, ref);
  const items = [...staying(src, task, "needs", (item) => !remove.includes(item.replaceAll('"', "").toLowerCase())), ...add.map(quoted)];
  return changed(src, ref, ref, field(src, task.source, "needs", items.join(","), "needs:"), { needs: [...task.needs.filter((n) => !remove.includes(n)), ...add].sort() });
}

/** Change which tasks, by ref, a task names in its after:. */
export function changeAfter(src: string, ref: string, add: readonly string[], remove: readonly string[]): string {
  const { task, refs } = find(src, ref);
  const nameless = add.find((r) => !r.startsWith("^"));
  if (nameless !== undefined) throw new CannotWrite(`it waits for ${nameless}, which has no ^id`);
  const items = [...staying(src, task, "after", (item) => !remove.includes(`^${item.replace(/[+-]\d+[dw]$/, "")}`)), ...add.map((r) => r.slice(1))];
  const waits = task.dependsOn.map(({ id, lag }) => ({ on: refs.get(id) ?? id, lag })).filter(({ on }) => !remove.includes(on));
  return changed(src, ref, ref, field(src, task.source, "after", items.join(","), "after:"), { dependsOn: [...waits.map(({ on, lag }) => `${on} ${String(lag)}`), ...add.map((r) => `${r} 0`)].sort() });
}

/** What comes before the text under a task. */
const under = (src: string, { source }: ListedTask): string => src.slice(src.lastIndexOf("\n", source.from - 1) + 1, source.from).replace(/[^\t]/g, " ");

/** Put a text under a task, in place of what is there, or after it. Its parts, and lines of fields, stay. */
export function setNotes(src: string, ref: string, text: string, { add = false } = {}): string {
  const { list, task } = find(src, ref);
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const lines = src.split(/\r?\n/);
  const lineOf = (at: number) => src.slice(0, at).split("\n").length;
  const parts = list.tasks.filter((t) => t.parent === task.id).map((t) => t.source);
  const fields = new Set(Object.values(task.source.fields).flatMap((span) => (span ? [lineOf(span.from)] : [])));
  const noted: number[] = [];
  for (let n = task.source.line + 1; n <= task.source.endLine; n++) if (!fields.has(n) && !parts.some((p) => p.line <= n && n <= p.endLine)) noted.push(n);
  const written = noted.map((n) => (lines[n - 1] ?? "").trim()).filter((l) => l !== "");
  // Such as code, or what is under a bullet: not among what todospace was told, so not to be lost.
  if (!add && notesRead(written) !== task.notes) throw new CannotWrite("what is written under it has more than todospace can show");
  if (!add && written.length !== (task.notes === "" ? 0 : task.notes.split("\n").length)) throw new CannotWrite("what is written under it has more than todospace can show");
  const gone = new Set(add ? [] : noted);
  const said = sayNotes(text);
  const last = Math.max(task.source.line, ...fields, ...(add ? noted.filter((n) => (lines[n - 1] ?? "").trim() !== "") : []));
  const put = said.map((l) => under(src, task) + l);
  const next = lines.flatMap((l, i) => [...(gone.has(i + 1) ? [] : [l]), ...(i + 1 === last ? put : [])]).join(eol);
  const read = notesRead(said);
  return changed(src, ref, ref, [{ from: 0, to: src.length, text: next }], { notes: add && task.notes !== "" ? `${task.notes}\n${read}` : read });
}

/** Add a task as the last part of another, or at the end. after: the ^ids it names, without their ^. */
export function addTask(src: string, key: string, t: Terms, after: readonly string[], parent: string | null): string {
  const list = read(src);
  const { edit } = addMarkdownTask(src, list, { title: sayTitle(t.title), name: key, fields: wordsOf(t, after), under: parent === null ? null : find(src, parent).task.id });
  const ref = `^${key}`;
  const added = changed(src, null, ref, [edit], {});
  if (find(added, ref).task.title !== t.title) throw new CannotWrite("its title would not read as asked");
  return t.body === "" ? added : setNotes(added, ref, t.body);
}
