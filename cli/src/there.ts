// An organization's tasks as todospace has them, for what puts them beside or into a Tasklines file.
import { LIST_LIMITS, TASK_STATES, TodospaceError, isSatisfied, type ErrorCode, type InputOf, type TaskDetail, type TodospaceClient } from "@todospace/spec";
import type { Status } from "./merge.ts";

export type { Status };

export interface Organization {
  client: TodospaceClient;
  organization: string;
}

const UNFINISHED = TASK_STATES.filter((s) => !isSatisfied(s));

/** Every task the filter lists. */
async function tasksWhere({ client, organization }: Organization, filter: Omit<InputOf<"list_tasks">, "organization" | "limit" | "after">): Promise<TaskDetail[]> {
  const found: TaskDetail[] = [];
  for (let after: string | null | undefined; after !== null; ) {
    const page = await client.call("list_tasks", { organization, limit: LIST_LIMITS.max, ...filter, ...(after === undefined ? {} : { after }) });
    found.push(...page.tasks);
    after = page.next;
  }
  return found;
}

/** Every unfinished task, by id. One that changes state meanwhile may be missed: ask for it by itself. */
export async function unfinishedTasks(of: Organization, filter: Pick<InputOf<"list_tasks">, "queue" | "tag"> = {}): Promise<Map<string, TaskDetail>> {
  const lists = await Promise.all(UNFINISHED.map((state) => tasksWhere(of, { ...filter, state })));
  return new Map(lists.flat().map((t) => [t.id, t]));
}

/** A task, or null for none. */
export async function taskThere({ client, organization }: Organization, task: string): Promise<TaskDetail | null> {
  try {
    return await client.call("get_task", { organization, task });
  } catch (e) {
    if (e instanceof TodospaceError && e.code === ("not_found" satisfies ErrorCode)) return null;
    throw e;
  }
}

/** Its state as the file marks it: a task that was split goes on in its parts, and one that failed is to be tried again. */
export const statusOf = ({ state }: Pick<TaskDetail, "state">): Status => (state === "leased" ? "active" : state === "done" || state === "cancelled" ? state : "open");
