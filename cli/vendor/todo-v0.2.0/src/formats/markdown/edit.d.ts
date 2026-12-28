import type { Model, ModelTask, Span } from "../../model/task.js";

/** Put text in place of what is there. */
export interface Edit extends Span {
  text: string;
}
/** Set, replace or remove one field of a task: mark is what it begins with, such as due:. */
export function field(src: string, source: ModelTask["source"], key: string, value: string | null, mark: string): Edit[];
/** Add a task as the last part of under, or at the end. line is where it will be. */
export function addMarkdownTask(src: string, model: Pick<Model, "sections" | "tasks">, task: { title: string; name: string; fields: readonly string[]; under: string | null }): { edit: Edit; line: number };
