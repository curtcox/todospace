// Waits longer than a call is held, which are the protocol's tasks (waits.ts): what starts one, and what a client asks of it.
import { MCP_METHODS, MCP_RESULT, WAIT_FIELD } from "@todospace/spec";
import { toApiError } from "../errors.ts";
import { randomDigits } from "../ids.ts";
import { failureOf, resultOf, run, textArgument, type Catalog, type McpCall, type Methods, type Result, type Served, type ToolCall } from "./call.ts";
import { isWaiting, mayImprove, noTask, requireTasks, taskIdOf, taskOf, waitOf, type Wait } from "./waits.ts";

/** One look at what a wait asks for: what it answers now, and whether it is worth looking again. */
async function look(c: McpCall, tool: Served, wait: Wait, reserved: Record<string, unknown> = {}): Promise<{ result: Result; again: boolean }> {
  try {
    const reply = await run(tool, c, { ...wait.arguments, [WAIT_FIELD]: 0 }, { reserved, key: wait.key });
    return { result: resultOf(reply), again: mayImprove(reply) };
  } catch (e) {
    const error = toApiError(e);
    return { result: failureOf(error), again: error.status >= 500 || error.code === "rate_limited" };
  }
}

/** Answer a long wait: with the call's result if there is one already, else with a task. Null when its id would be too long. */
export async function startWait(c: McpCall, { tool, raw, reserved, key }: ToolCall, wait_s: number): Promise<Result | null> {
  const { [WAIT_FIELD]: _wait, ...args } = raw;
  const wait: Wait = { caller: c.principal.id, tool: tool.op.name, arguments: args, key: key ?? `mcp-task-${randomDigits(26)}`, since: Date.now(), wait_s };
  const taskId = taskIdOf(wait);
  if (taskId === null) return null;
  const { result, again } = await look(c, tool, wait, reserved);
  // A first look that failed says so at once: the call can simply be made again.
  return again && result.isError !== true ? { resultType: MCP_RESULT.task, ...taskOf(taskId, wait, Date.now(), null) } : result;
}

/** The wait a request about a task names, and its tool. */
function readWait(served: Catalog, c: McpCall): { taskId: string; wait: Wait; tool: Served } {
  requireTasks(c.exchange, c.params);
  const taskId = textArgument(c.params, "taskId");
  const wait = waitOf(taskId, c.principal.id, Date.now());
  const tool = served.get(wait.tool);
  if (tool?.op.input.properties?.[WAIT_FIELD] === undefined) throw noTask();
  return { taskId, wait, tool };
}

async function getTask(served: Catalog, c: McpCall): Promise<Result> {
  const { taskId, wait, tool } = readWait(served, c);
  const { result, again } = await look(c, tool, wait);
  const now = Date.now();
  return taskOf(taskId, wait, now, again && isWaiting(wait, now) ? null : result);
}

/** Nothing asks a task's client for input, and a wait that is no longer polled takes no work, so there is nothing to do. */
async function acknowledgeTask(served: Catalog, c: McpCall): Promise<Result> {
  readWait(served, c);
  return {};
}

export const taskMethods = (served: Catalog): Methods => ({
  [MCP_METHODS.getTask]: (c) => getTask(served, c),
  [MCP_METHODS.updateTask]: (c) => acknowledgeTask(served, c),
  [MCP_METHODS.cancelTask]: (c) => acknowledgeTask(served, c),
});
