// Tools (PLAN §8.3): each operation is one. A call that may be held is answered on a stream, if the client takes
// one, or for longer than that as a task (tasks.ts).
import { ASK_LIMITS, IDEMPOTENCY_ARGUMENT, LONG_WAIT, MCP_METHODS, WAIT_FIELD, acceptsIdempotencyKey, isReservedParam, metaOf, undoOf, validate, waitAsked, withLongWait } from "@todospace/spec";
import { organizationsOf } from "../directory/organizations.ts";
import { toApiError } from "../errors.ts";
import { FRESH, argumentsIn, failureOf, offered, resultOf, run, textArgument, type Catalog, type McpCall, type Methods, type Result, type ToolCall } from "./call.ts";
import { RpcError, resultMessage } from "./protocol.ts";
import { pause, streamed, takesStream, type Stream } from "./stream.ts";
import { startWait } from "./tasks.ts";
import { WAITING, isLong, knowsTasks } from "./waits.ts";

/** The tool a call names, and its arguments with the reserved ones apart. */
function readCall(served: Catalog, c: McpCall): ToolCall {
  const name = textArgument(c.params, "name");
  const tool = served.get(name);
  if (!tool) throw new RpcError("invalid_params", `Unknown tool: ${name}`);
  const raw = { ...argumentsIn(c.params) };
  const reserved: Record<string, unknown> = {};
  for (const k of Object.keys(raw)) {
    if (!isReservedParam(k)) continue;
    reserved[k] = raw[k];
    delete raw[k];
  }
  // Anything but text stays in the input, where it is refused as a field no operation has.
  const given = raw[IDEMPOTENCY_ARGUMENT];
  const key = typeof given === "string" && acceptsIdempotencyKey(tool.op) ? given : null;
  if (key !== null) delete raw[IDEMPOTENCY_ARGUMENT];
  return { tool, raw, reserved, key };
}

/** How often a held call tells the client it is still waiting. */
const PROGRESS_MS = 5000;

/** Tell a client that asked for progress how long its call has been held, until the signal. */
async function tellProgress(c: McpCall, { send }: Stream, total: number, until: AbortSignal): Promise<void> {
  const progressToken = metaOf(c.params).progressToken;
  if (typeof progressToken !== "string" && typeof progressToken !== "number") return;
  const start = Date.now();
  for (;;) {
    await pause(PROGRESS_MS, until);
    if (until.aborted) return;
    await send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: Math.round((Date.now() - start) / 1000), total, message: WAITING } });
  }
}

async function answerCall(c: McpCall, { tool, raw, reserved, key }: ToolCall): Promise<Result> {
  try {
    return resultOf(await run(tool, c, raw, { reserved, key }));
  } catch (e) {
    return failureOf(toApiError(e));
  }
}

/**
 * The client hung up before the answer reached it: undo what the call did (a new lease is given
 * back), rather than leave it to no one. A call with a key is left alone: its retry gets the
 * same answer.
 */
async function undo(served: Catalog, c: McpCall, { tool, raw, key }: ToolCall, result: Result): Promise<void> {
  if (key !== null) return;
  for (const { operation, input } of undoOf(tool.op, raw, result.structuredContent)) {
    const by = served.get(operation);
    if (by) await run(by, c, input, { uncounted: true });
  }
}

/** A tool's answer: at once, or on a stream for a call that may be held, if the client takes one. */
async function callTool(served: Catalog, c: McpCall): Promise<Result | Response> {
  const call = readCall(served, c);
  const asked = waitAsked(call.tool.op, call.raw);
  if (isLong(asked) && knowsTasks(c.exchange, c.params) && validate(LONG_WAIT, asked).problems.length === 0) {
    const task = await startWait(c, call, asked);
    if (task) return task;
    call.raw[WAIT_FIELD] = ASK_LIMITS.max_wait_s;
  }
  const wait_s = waitAsked(call.tool.op, call.raw);
  if (wait_s === 0 || !takesStream(c.req)) return answerCall(c, call);
  return streamed(c.waitUntil, async (stream) => {
    const over = new AbortController();
    void tellProgress(c, stream, wait_s, AbortSignal.any([over.signal, stream.gone]));
    const result = await answerCall(c, call);
    over.abort();
    if (await stream.present()) await stream.send(resultMessage(c.exchange, result));
    else await undo(served, c, call, result);
  });
}

export const toolMethods = (served: Catalog): Methods => ({
  "tools/list": async (c) => {
    const organizations = await organizationsOf(c.env.DB, c.principal);
    const long = knowsTasks(c.exchange, c.params);
    return { tools: [...served.values()].filter(({ op }) => offered(c.principal, organizations, op.scope)).map(({ tool }) => (long ? withLongWait(tool) : tool)), ...FRESH.caller };
  },
  [MCP_METHODS.callTool]: (c) => callTool(served, c),
});
