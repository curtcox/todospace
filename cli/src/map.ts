// The first pass of importing a Tasklines file (PLAN §8.9), checked against
// spec/vectors/import-map.json: each unfinished task becomes one to report, by rule alone, and what
// the file leaves open becomes a question on the task it is about. The same file always gives the
// same result. Nothing is sent here, and task text is only copied, never read as instructions.
import { DAY_MS, EVERY, IMPORTANCE, NEW_TASK, validate, defined, type NewTaskInput, type SchemaProblem } from "@todospace/spec";
import { findCycles } from "../vendor/todo-v0.2.0/src/analyze/cycles.js";
import { workOutNeeds, type Capability, type Doubt } from "./needs.ts";
import type { ListedTask, TaskList } from "./tasklines.ts";

/** What the file does not settle about a task. */
export type Question =
  /** Marked in progress: only the repository shows what is left. */
  | { kind: "in_progress" }
  /** Its assignee may stand for more than it says it needs. */
  | { kind: "needs"; assignees: readonly string[]; doubt: Doubt; candidates: Capability[] }
  /** Its box disagrees with something else about it. */
  | { kind: "state"; because: StateDoubt }
  /** It waits for a name no task has. */
  | { kind: "prerequisite"; missing: string }
  /** It would wait for itself, through these references. */
  | { kind: "cycle"; through: string[] }
  /** todospace would refuse it as it stands. */
  | { kind: "unfit"; problems: SchemaProblem[] };

/** Why an unfinished task may be finished. */
type StateDoubt =
  /** It has a done: date. */
  | "done_date"
  /** A line of its notes says it is done. */
  | "done_note"
  /** Every part of it is finished. */
  | "parts_finished"
  /** The task it is part of is done. */
  | "parent_done";

/** An unfinished task of the file, as it would be reported. Settled when it has no questions. */
export interface MappedTask {
  /** What it is known by, now and when the file is imported again: ^its-id, or its section and title. */
  ref: string;
  line: number;
  /** Everything but what it waits for. */
  task: NewTaskInput;
  /** The unfinished tasks it waits for, by ref. */
  after: string[];
  /** The capabilities in task.needs that the file does not write, and why each is there. */
  added: Capability[];
  /** What todospace has no field for, as the file writes it. It is kept at the end of the body. */
  kept: string[];
  /** It has no ^id, so it is a new task once it is renamed or moved. */
  unnamed: boolean;
  questions: Question[];
}

/** What goes before those at the end of a body. */
const KEPT = "In the file, but with no field here:";
/** A body without them. */
export const withoutKept = (body: string): string => body.replace(new RegExp(`(^|\\n\\n)${KEPT} .*$`), "");

const DONE_NOTE = /^(?:• )?done\s*(?::|\.|\d{4}-)/i;
/** What a finished task's notes say came of it: all that follows "Done:". */
export const saidDone = (notes: string): string | undefined => /(?:^|\n)(?:• )?done\s*:\s*(\S[\s\S]*)$/i.exec(notes)?.[1]?.trim();
const PRIORITY: Record<NonNullable<ListedTask["priority"]>, number> = { high: IMPORTANCE.default + 1, low: IMPORTANCE.default - 1 };

export const isFinished = (t: Pick<ListedTask, "status">) => t.status === "done" || t.status === "cancelled";
/** The start of a day, or of one some days later. The file gives no time zone, so it is UTC's. */
const dayStart = (date: string, later = 0): string => new Date(Date.parse(`${date}T00:00:00Z`) + later * DAY_MS).toISOString();
const latest = (times: readonly string[]): string | undefined => [...times].sort().at(-1);

const parentsIn = (tasks: readonly ListedTask[]) => {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return (t: ListedTask) => (t.parent === null ? undefined : byId.get(t.parent));
};

/** Every task's ref, by its id in the file. */
export const refsIn = ({ tasks, sections }: TaskList): ReadonlyMap<string, string> => refsOf(tasks, sections, parentsIn(tasks));

/** What each task waits for, finished or not, by ref: what it and all it is part of name in after:, and its parts. */
export function waitsIn(list: TaskList): ReadonlyMap<string, string[]> {
  const refs = refsIn(list);
  const parentOf = parentsIn(list.tasks);
  const named = (t: ListedTask): string[] => {
    const parent = parentOf(t);
    return [...t.dependsOn.map((d) => d.id), ...(parent === undefined ? [] : named(parent))];
  };
  return new Map(list.tasks.map((t) => [refs.get(t.id) ?? t.id, [...new Set([...named(t), ...t.children])].flatMap((id) => refs.get(id) ?? []).sort()]));
}

/** The finished tasks of the file, by the refs they had when they were unfinished. */
export function finishedIn(list: TaskList): { ref: string; title: string }[] {
  const refs = refsIn(list);
  return list.tasks.filter(isFinished).map((t) => ({ ref: refs.get(t.id) ?? t.id, title: t.title }));
}

/** Every unfinished task of the file as one to report to todospace, in the file's order. */
export function mapTasks({ tasks, sections, people }: TaskList, source: string): MappedTask[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const find = (id: string): ListedTask[] => {
    const t = byId.get(id);
    return t === undefined ? [] : [t];
  };
  const parentOf = parentsIn(tasks);
  /** A task, what it is part of, and so on up. */
  const line = (t: ListedTask): ListedTask[] => {
    const parent = parentOf(t);
    return [t, ...(parent === undefined ? [] : line(parent))];
  };
  const refs = refsOf(tasks, sections, parentOf);
  const refOf = (t: ListedTask) => refs.get(t.id) ?? t.id;

  // What a task gives is something to wait for, unless a person has it, as in Todo.
  const skills = new Set(people.flatMap((p) => p.can));
  const giversOf = (name: string) => (skills.has(name) ? [] : tasks.filter((t) => t.status !== "cancelled" && t.gives.includes(name)));
  const capabilities = (t: ListedTask) => t.needs.filter((n) => giversOf(n).every((g) => g === t));
  /** The unfinished tasks its own fields say it waits for. */
  const ownPrerequisites = (t: ListedTask): ListedTask[] => {
    const givers = t.needs.map((n) => giversOf(n).filter((g) => g !== t));
    return [...t.dependsOn.flatMap((d) => find(d.id)), ...givers.filter((g) => !g.some((x) => x.status === "done")).flat()].filter((p) => !isFinished(p));
  };
  /** Whoever it is assigned to, or what it is part of is. */
  const assigneesOf = (t: ListedTask) => line(t).find((x) => x.assignees.length > 0)?.assignees ?? [];
  const assigned = new Map(tasks.map((t) => [t.id, { needs: capabilities(t), assignees: assigneesOf(t) }]));

  const mapped = tasks
    .filter((t) => !isFinished(t) && !line(t).some((x) => x.status === "cancelled"))
    .map((t): MappedTask => {
      const above = line(t);
      const parts = t.children.flatMap(find);
      const prerequisites = [...new Set([...above.flatMap(ownPrerequisites), ...parts.filter((p) => !isFinished(p))])];
      const { needs, assignees } = assigned.get(t.id) ?? { needs: t.needs, assignees: [] };
      const worked = workOutNeeds({ needs, assignees }, people, [...assigned].filter(([id]) => id !== t.id).map(([, a]) => a));

      // A day to start on, its own or from what it is part of, or after a lag from a finished task.
      const lags = above.flatMap((x) => x.dependsOn).flatMap((d) => find(d.id).map((on) => ({ on, lag: d.lag })));
      const starts = [
        ...above.flatMap((x) => (x.start === null ? [] : [dayStart(x.start)])),
        ...lags.flatMap(({ on, lag }) => (lag > 0 && on.status === "done" && on.done !== null ? [dayStart(on.done, lag)] : [])),
      ];
      const start = latest(starts);
      const due = above.find((x) => x.due !== null)?.due ?? null;
      // Tasklines also takes 0d and 02w, which todospace does not.
      const repeats = t.recurrence !== null && validate(EVERY, t.recurrence).problems.length === 0;
      const kept = [
        ...(t.recurrence === null || repeats ? [] : [`every:${t.recurrence}`]),
        ...lags.filter(({ on, lag }) => lag !== 0 && !isFinished(on)).map(({ on, lag }) => `after:${on.key ?? on.title}${lag > 0 ? "+" : ""}${String(lag)}d`),
        ...t.images.map((i) => `![${i.alt}](${i.url})`),
      ];
      const body = [t.notes, ...(kept.length > 0 ? [`${KEPT} ${kept.join(" ")}`] : [])].filter((x) => x !== "").join("\n\n");
      const ref = refOf(t);
      const task: NewTaskInput = {
        title: t.title,
        ...(body !== "" ? { body } : {}),
        ...(worked.needs.length > 0 ? { needs: worked.needs } : {}),
        ...(t.priority !== null ? { importance: PRIORITY[t.priority] } : {}),
        // A due date includes all of its day.
        ...(due !== null ? { value_curve: { kind: "deadline", due: dayStart(due, 1) } } : {}),
        ...defined({ not_before: start }),
        ...(t.recurrence !== null && repeats ? { every: t.recurrence } : {}),
        ...(t.estimate !== null ? { est: { p50: t.estimate } } : {}),
        ...(t.tags.length > 0 ? { tags: t.tags } : {}),
        external: { source, id: ref },
      };
      const questions: Question[] = [
        ...(t.status === "active" ? [{ kind: "in_progress" } as const] : []),
        ...stateDoubts(t, parts, parentOf(t)).map((because) => ({ kind: "state", because }) as const),
        ...(worked.sure ? [] : [{ kind: "needs", assignees, doubt: worked.doubt, candidates: worked.candidates } as const]),
        ...above.flatMap((x) => x.missing).map((missing) => ({ kind: "prerequisite", missing }) as const),
      ];
      // As it will be sent, but with short stand-ins for the ids of what it waits for.
      const { problems } = validate(NEW_TASK, { ...task, after: prerequisites.map((p) => p.id) });
      if (problems.length > 0) questions.push({ kind: "unfit", problems });
      return {
        ref,
        line: t.source.line,
        task,
        after: prerequisites.map(refOf),
        added: worked.sure ? worked.added : [],
        kept,
        unnamed: t.key === null,
        questions,
      };
    });

  // Todo finds the loops that after: makes; what tasks give each other can make more.
  for (const through of loops(mapped)) for (const m of mapped) if (through.includes(m.ref)) m.questions.push({ kind: "cycle", through });
  return mapped;
}

/** The loops of tasks, by ref, that would wait for each other. */
export function loops(tasks: readonly Pick<MappedTask, "ref" | "after">[]): string[][] {
  const nodes = tasks.map((t, i) => ({ id: `t${String(i)}`, ref: t.ref }));
  const idOf = new Map(nodes.map((n) => [n.ref, n.id]));
  const waiting = tasks.map((t, i) => ({ id: `t${String(i)}`, children: [], dependsOn: t.after.flatMap((ref) => idOf.get(ref) ?? []).map((id) => ({ id })) }));
  return findCycles(waiting, new Map(waiting.map((w) => [w.id, w])), () => []).map((loop) => loop.flatMap((id) => nodes.find((n) => n.id === id)?.ref ?? []));
}

/** What says that an unfinished task may be finished. */
function stateDoubts(t: ListedTask, parts: readonly ListedTask[], parent: ListedTask | undefined): StateDoubt[] {
  return [
    ...(t.done !== null ? (["done_date"] as const) : []),
    ...(t.notes.split("\n").some((l) => DONE_NOTE.test(l)) ? (["done_note"] as const) : []),
    ...(parts.length > 0 && parts.every(isFinished) ? (["parts_finished"] as const) : []),
    ...(parent?.status === "done" ? (["parent_done"] as const) : []),
  ];
}

/**
 * What each task is known by: ^its-id, or without one its title under what it is part of, or under
 * its section. One that is taken already is numbered, so each names one task.
 */
function refsOf(tasks: readonly ListedTask[], sections: TaskList["sections"], parentOf: (t: ListedTask) => ListedTask | undefined): ReadonlyMap<string, string> {
  const refs = new Map<string, string>();
  const used = new Set(tasks.flatMap((t) => (t.key === null ? [] : [`^${t.key}`])));
  for (const t of tasks) {
    if (t.key !== null) {
      refs.set(t.id, `^${t.key}`);
      continue;
    }
    const parent = parentOf(t);
    const under = parent === undefined ? (sections[t.section ?? -1]?.title ?? "") : (refs.get(parent.id) ?? "");
    const base = `${under} > ${t.title}`.trimStart();
    let ref = base;
    for (let n = 2; used.has(ref); n++) ref = `${base} (${String(n)})`;
    used.add(ref);
    refs.set(t.id, ref);
  }
  return refs;
}
