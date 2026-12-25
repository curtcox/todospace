// Reading a Tasklines file (PLAN §8.9) with Todo's own parser, so a file means here what it means
// in Todo and to `tasklines check`: its tasks, its people, and what is wrong with it.
import { analyze } from "../vendor/todo-v0.1.0/src/analyze/index.js";
import { tasklines } from "../vendor/todo-v0.1.0/src/formats/markdown/flavors.js";
import { finishModel, type Diagnostic, type ModelPerson, type ModelTask } from "../vendor/todo-v0.1.0/src/model/task.js";

/** A task in the file. */
export type ListedTask = ModelTask & {
  /** The ids of its parts. */
  children: string[];
  /** What its after: names that no task is called. */
  missing: string[];
};
/** Someone or something the file declares, with what they can do. */
type ListedPerson = ModelPerson;
type Problem = Diagnostic;

export interface TaskList {
  tasks: ListedTask[];
  /** The headings that tasks are under, but for the file's title. */
  sections: { title: string; level: number; line: number }[];
  people: readonly ListedPerson[];
  /** What `tasklines check` warns of, by line. */
  warnings: readonly Problem[];
}

/** A file that `tasklines check` would refuse: a name used twice, or tasks that wait for each other. */
export class TasklinesError extends Error {
  override name = "TasklinesError";
  readonly problems: readonly Problem[];
  constructor(problems: readonly Problem[]) {
    super(problems.map((p) => `line ${String(p.line)}: ${p.message}`).join("\n"));
    this.problems = problems;
  }
}

/** For a text read only for what it says, whatever the day. */
export const ANY_DAY = "2000-01-01";

/** Read a Tasklines file's text. Some warnings depend on the day (YYYY-MM-DD). Throws TasklinesError for one with errors. */
export function readTasklines(src: string, today: string): TaskList {
  const raw = tasklines(src);
  const { tasks, sections, people, diagnostics } = analyze(finishModel(raw), today);
  const errors = diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) throw new TasklinesError(errors);
  // Todo leaves these out of dependsOn, saying so only in a warning's words.
  const known = new Set(tasks.map((t) => t.key));
  const missing = (i: number) => (raw.tasks[i]?.after ?? []).map((a) => a.key).filter((k) => !known.has(k));
  return { tasks: tasks.map((t, i) => ({ ...t, missing: missing(i) })), sections, people, warnings: diagnostics.filter((d) => d.severity === "warning") };
}
