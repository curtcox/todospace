// What a task's page has to show.
import type { ReplyOf } from "@todospace/spec";

export type Task = ReplyOf<"get_task">;
export type Shown = { task: Task; why: ReplyOf<"explain_task"> };
