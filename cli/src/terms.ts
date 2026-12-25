// A task in Tasklines' terms (PLAN §8.9): what a line of the file can say of it, from the file or from
// todospace, so that the two can be compared; and the words that say it.
import { DAY_MS, DEFAULT_VALUE_CURVE, IMPORTANCE, type NewTaskInput, type TaskDetail, type ValueCurve } from "@todospace/spec";
import { withoutKept } from "./map.ts";
import { ANY_DAY, readTasklines } from "./tasklines.ts";

/** What there is one of. Null is none; one left out is something Tasklines can't say, so nothing is known of it. */
export interface Single {
  title: string;
  body: string;
  priority: "high" | "low" | null;
  /** The last day it may be done, YYYY-MM-DD. */
  due?: string | null;
  start?: string | null;
  every: string | null;
  /** Hours. */
  est: number | null;
}
/** What there are several of, sorted. */
export interface Several {
  needs: string[];
  tags: string[];
  /** The refs of what it waits for. */
  after: string[];
}
export type Terms = Single & Several;

/** Any space or line break as one space. */
export const oneLine = (text: string): string => (text.match(/\S+/g) ?? []).join(" ");

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const isDay = (ms: number): boolean => ms % DAY_MS === 0;

function dueIn(curve: ValueCurve): Pick<Single, "due"> {
  if (curve.kind === "standard") return { due: null };
  if (curve.kind !== "deadline") return {};
  const at = Date.parse(curve.due);
  // A due date includes all of its day.
  return { due: day(isDay(at) ? at - DAY_MS : at) };
}

/** Only midnight is a day to start on: any other time is when a task that failed may be tried again. */
function startIn(time: string | null): Pick<Single, "start"> {
  if (time === null) return { start: null };
  const at = Date.parse(time);
  return isDay(at) ? { start: day(at) } : {};
}

const estimateIn = (hours: number | undefined): number | null => (hours === undefined || hours >= 100_000 ? null : Math.round(hours * 100) / 100);
const TAG = /^\p{L}[\p{L}\p{N}_/-]*$/u;
const sorted = (names: readonly string[]): string[] => [...new Set(names)].sort();

/** The capabilities, and tags, that a line can name, as it names them. */
export const needsIn = (names: readonly string[]): string[] => sorted(names.map((n) => n.toLowerCase()).filter((n) => !n.includes('"')));
export const tagIn = (tag: string): string => tag.replace(/^#/, "");
export const tagsIn = (tags: readonly string[]): string[] => sorted(tags.map(tagIn).filter((t) => TAG.test(t)));

type Said = Pick<NewTaskInput, "title" | "body" | "needs" | "tags" | "importance" | "every"> & { curve: ValueCurve | undefined; not_before: string | null; est: number | undefined };
function termsOf({ title, body, needs, tags, importance = IMPORTANCE.default, every, curve = DEFAULT_VALUE_CURVE, not_before, est }: Said, after: readonly string[]): Terms {
  return {
    title: oneLine(title),
    body: withoutKept(body ?? ""),
    priority: importance > IMPORTANCE.default ? "high" : importance < IMPORTANCE.default ? "low" : null,
    ...dueIn(curve),
    ...startIn(not_before),
    every: every ?? null,
    est: estimateIn(est),
    needs: needsIn(needs ?? []),
    tags: tagsIn(tags ?? []),
    after: sorted(after),
  };
}

/** A task as it would be reported, in the file's terms. */
export const termsOfNew = (t: NewTaskInput, after: readonly string[]): Terms => termsOf({ ...t, curve: t.value_curve, not_before: t.not_before ?? null, est: t.est?.p50 }, after);
/** A task as todospace has it. refOf gives the ref of one it waits for, if that is in the file. */
export const termsOfTask = (t: TaskDetail, refOf: (id: string) => string | undefined): Terms =>
  termsOf({ ...t, every: t.every ?? undefined, curve: t.value_curve, est: t.est?.p50_h }, t.after.flatMap((id) => refOf(id) ?? []));

export const quoted = (name: string): string => (/[\s,]/.test(name) ? `"${name}"` : name);
/** The words of each field that has some, but for its ^id. after: the ^ids it names, without their ^. */
export function wordsOf(t: Pick<Terms, "priority" | "due" | "start" | "every" | "est" | "needs" | "tags">, after: readonly string[], who: readonly string[] = []): string[] {
  const several = (mark: string, names: readonly string[]) => (names.length > 0 ? [`${mark}:${names.join(",")}`] : []);
  const single = (mark: string, value: string | null | undefined) => (value ? [`${mark}:${value}`] : []);
  return [
    ...several("after", after),
    ...several("needs", t.needs.map(quoted)),
    ...several("who", who),
    ...single("est", t.est === null ? null : `${String(t.est)}h`),
    ...single("start", t.start),
    ...single("due", t.due),
    ...single("every", t.every),
    ...(t.priority === null ? [] : [`!${t.priority}`]),
    ...t.tags.map((tag) => `#${tag}`),
  ];
}

const readOne = (text: string) => {
  const { tasks, people, sections } = readTasklines(text, ANY_DAY);
  return tasks.length === 1 && people.length === 0 && sections.length === 0 ? tasks[0] : undefined;
};

/** A title written so that none of it reads as a field: as it is, or with those marks escaped. */
export function sayTitle(title: string): string {
  const one = readOne(`- [ ] ${title} ^x`);
  if (one?.title === title) return title;
  return title.replace(/(^|\s)([\^#!])(?=\S)/g, "$1\\$2").replace(/(^|\s)([A-Za-z]+):(?=\S)/g, "$1$2\\:");
}

/** That title as it is read back: not as it was if it has a mark escaped already, which nothing can say. */
export const titleRead = (title: string): string | undefined => readOne(`- [ ] ${sayTitle(title)} ^x`)?.title;

/** A text as lines under a task. One that would be a task, a heading, code or a field there begins with •. */
export function sayNotes(text: string): string[] {
  const reads = (line: string): boolean => {
    const notes = readOne(`# x\n- [ ] x\n  ${line}\n  y`)?.notes;
    return notes === `${line}\ny` || notes === `• ${line.replace(/^\S+\s+/, "")}\ny`;
  };
  return text.split("\n").map((l) => l.trim()).filter((l) => l !== "").map((line) => (reads(line) ? line : `• ${line}`));
}
/** Those lines as they are read back. */
export const notesRead = (lines: readonly string[]): string => readOne(["- [ ] x", ...lines.map((l) => `  ${l}`)].join("\n"))?.notes ?? "";
