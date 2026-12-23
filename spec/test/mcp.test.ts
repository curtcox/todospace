import { describe, expect, it } from "vitest";
import { IDEMPOTENCY_ARGUMENT, LONG_WAIT, MCP_METHODS, MCP_PROMPTS, MCP_RESOURCES, OPERATIONS, OPERATION_BY_NAME, checkOperations, defineOperation, fromMcpHeader, mcpNameOf, pathParams, resourceAt, rpcMessage, s, resourceUri, toMcpHeader, toolOf, undoOf, withLongWait, type Operation } from "../src/index.ts";

const byName = (name: string): Operation => {
  const op = OPERATION_BY_NAME.get(name);
  if (!op) throw new Error(name);
  return op;
};

describe("toolOf", () => {
  it("gives every operation a schema model APIs take: an object with no oneOf at the top", () => {
    for (const op of OPERATIONS) {
      const { inputSchema, outputSchema } = toolOf(op);
      expect([inputSchema.type, inputSchema.oneOf, outputSchema.type], op.name).toEqual(["object", undefined, "object"]);
    }
  });

  it("says in words what each outcome of report_done needs", () => {
    const { description, inputSchema } = toolOf(byName("report_done"));
    expect(description).toContain("With outcome done: none of parts, keep_first, failure, retry.");
    expect(description).toContain("With outcome decomposed: needs parts; may have keep_first.");
    expect(description).toContain("With outcome failed: needs failure; may have retry.");
    expect(Object.keys(inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["dry_run", IDEMPOTENCY_ARGUMENT, "parts"]));
  });

  it("hints at what a call does, and takes a key only where one matters", () => {
    expect(toolOf(byName("list_tasks")).annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(toolOf(byName("remove_member")).annotations.destructiveHint).toBe(true);
    for (const name of ["list_tasks", "heartbeat"]) expect(toolOf(byName(name)).inputSchema.properties, name).not.toHaveProperty(IDEMPOTENCY_ARGUMENT);
    expect(toolOf(byName("whoami")).title).toBe("Whoami");
    expect(toolOf(byName("ask_for_work")).title).toBe("Ask for work");
  });

  it("offers a longer wait only on a tool that waits", () => {
    const [ask, me] = [toolOf(byName("ask_for_work")), toolOf(byName("whoami"))];
    expect(withLongWait(ask).inputSchema.properties?.wait_s).toEqual(LONG_WAIT);
    expect(ask.inputSchema.properties?.wait_s).not.toEqual(LONG_WAIT);
    expect(withLongWait(me)).toBe(me);
  });

  it("keeps the key's name free", () => {
    const bad = defineOperation({ name: "x", method: "POST", path: "/v1/x", summary: "x", scope: null, input: s.obj({ [IDEMPOTENCY_ARGUMENT]: s.str() }), reply: s.obj({}), tags: [] });
    expect(checkOperations([bad]).join()).toContain(IDEMPOTENCY_ARGUMENT);
  });
});

describe("resources", () => {
  it("are each answered by a read whose input their URI gives", () => {
    for (const r of Object.values(MCP_RESOURCES)) {
      const op = byName(r.operation);
      expect(op.readOnly).toBe(true);
      expect(pathParams(r.uriTemplate).sort()).toEqual([...(op.input.required ?? [])].sort());
    }
    expect(resourceAt(resourceUri(MCP_RESOURCES.summary, "org_1"))).toMatchObject({ resource: { operation: "get_outstanding" }, input: { organization: "org_1" } });
    expect(resourceAt("todospace://org/org_1/task/tsk_1")?.input).toEqual({ organization: "org_1", task: "tsk_1" });
    for (const uri of ["todospace://org/org_1", "todospace://org/a/b/summary", "todospace://org/%zz/summary", "https://example.com"]) expect(resourceAt(uri), uri).toBeNull();
  });
});

describe("undoOf", () => {
  const input = { organization: "org_1", wait_s: 5 };
  const lease = { id: "ls_1", fence: 2 };
  it("gives back a new lease, and nothing else", () => {
    const ask = byName("ask_for_work");
    expect(undoOf(ask, input, { outcome: "task", lease, resumed: false })).toEqual([{ operation: "release", input: { organization: "org_1", lease: "ls_1", fence: 2 } }]);
    for (const reply of [{ outcome: "task", lease, resumed: true }, { outcome: "try_again_later" }, undefined]) expect(undoOf(ask, input, reply)).toEqual([]);
    expect(undoOf(byName("whoami"), {}, { lease })).toEqual([]);
  });

  it("is checked against the operations it calls and the reply it reads", () => {
    const op = defineOperation({ name: "x", method: "POST", path: "/v1/x", summary: "x", scope: null, input: s.obj({}), reply: s.obj({}), undo: { calls: { nope: {} }, unless: "/gone" }, tags: [] });
    expect(checkOperations([op])).toEqual([expect.stringContaining("/gone"), expect.stringContaining("nope")]);
  });
});

it("prompts name only operations there are", () => {
  for (const p of MCP_PROMPTS) for (const name of p.text({ organization: "org_1" }).match(/\b[a-z]+(_[a-z]+)+\b/g) ?? []) {
    if (!["wait_s", "value_curve", "keeps_urgency", "try_again_later", "heartbeat_every_s", "lease_lost", "org_1"].includes(name)) expect(OPERATION_BY_NAME.has(name), `${p.name}: ${name}`).toBe(true);
  }
});

describe("the wire", () => {
  it("carries any name in a header", () => {
    for (const name of ["whoami", "a b", "", " padded ", "héllo 世界", "line\nbreak", "=?base64?literal?="]) {
      const header = toMcpHeader(name);
      expect(header).toMatch(/^[\x20-\x7e]*$/);
      expect(fromMcpHeader(header)).toBe(name);
    }
    expect(toMcpHeader("Hello, 世界")).toBe("=?base64?SGVsbG8sIOS4lueVjA==?=");
    expect([fromMcpHeader("=?base64?!?="), fromMcpHeader("=?base64?/w==?=")]).toEqual([null, null]);
  });

  it("names a task in a header, as it names a tool", () => {
    for (const method of [MCP_METHODS.getTask, MCP_METHODS.updateTask, MCP_METHODS.cancelTask]) expect(mcpNameOf({ method, params: { taskId: "t" } })).toEqual({ param: "taskId", value: "t" });
  });

  it("reads one request or notification, and nothing else", () => {
    expect(rpcMessage({ jsonrpc: "2.0", id: 0, method: "m" })).toEqual({ id: 0, method: "m", params: {} });
    expect(rpcMessage({ jsonrpc: "2.0", method: "m", params: { a: 1 } })).toEqual({ id: null, method: "m", params: { a: 1 } });
    for (const v of [null, [], {}, { jsonrpc: "2.0", id: 1, result: {} }, { jsonrpc: "2.0", id: null, method: "m" }, { jsonrpc: "2.0", id: 1.5, method: "m" }, { jsonrpc: "2.0", id: 1, method: "m", params: [] }]) expect(rpcMessage(v)).toBeNull();
  });
});
