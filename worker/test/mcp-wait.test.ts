// Asking for work over MCP and waiting for it: on a stream, or as a task to poll (PLAN §8.3).
import { describe, expect, it } from "vitest";
import { ASK_LIMITS, MCP_META, MCP_TASKS, RPC_ERRORS } from "@todospace/spec";
import { type Json, type Opts, send, rpc, tool, ok, orgWith, messages, pause } from "./mcp-client.ts";

describe("a held ask_for_work", () => {
  const ask = (org: string, args: Json = {}, opts: Opts = {}) => send("tools/call", { name: "ask_for_work", arguments: { organization: org, wait_s: 20, ...args } }, opts);
  const report = (org: string) => ok("report_needed", { organization: org, tasks: [{ title: "Ready" }] });

  it("answers on a stream once there is work", async () => {
    const org = await orgWith(["ana"]);
    const stream = messages(await ask(org));
    await report(org);
    expect(await stream.next()).toMatchObject({ id: 7, result: { resultType: "complete", structuredContent: { outcome: "task", task: { title: "Ready" } } } });
    expect(await stream.next()).toBeNull();
  });

  it("tells a client that asked how long it has waited", async () => {
    const org = await orgWith(["ana"]);
    const stream = messages(await ask(org, { wait_s: 6 }, { meta: { progressToken: "p" } }));
    expect(await stream.next()).toMatchObject({ method: "notifications/progress", params: { progressToken: "p", progress: 5, total: 6 } });
    expect(await stream.next()).toMatchObject({ result: { structuredContent: { outcome: "try_again_later" } } });
  }, 10_000);

  it("answers a client that takes no stream with JSON", async () => {
    const org = await orgWith(["ana"]);
    const res = ask(org, { wait_s: 1 }, { accept: "application/json" });
    expect((await res).headers.get("content-type")).toContain("application/json");
  });

  it("gives the task back if the client hung up, unless a retry can still claim it", async () => {
    for (const [key, state] of [[undefined, "open"], ["again", "leased"]] as const) {
      const org = await orgWith(["ana"]);
      const stream = messages(await ask(org, key === undefined ? {} : { idempotency_key: key }));
      await pause(50);
      await stream.cancel();
      const { created } = await report(org);
      // Longer than the wait takes to notice it.
      await pause(1600);
      expect((await ok("get_task", { organization: org, task: created[0].id })).state, String(key)).toBe(state);
    }
  });
});

describe("a longer wait, as a task to poll", () => {
  const knows: Opts = { meta: { [MCP_META.clientCapabilities]: { extensions: { [MCP_TASKS]: {} } } } };
  const wait = async (org: string, args: Json = {}, opts: Opts = {}): Promise<Json> => (await rpc("tools/call", { name: "ask_for_work", arguments: { organization: org, wait_s: 600, ...args } }, { ...knows, ...opts })).body.result as Json;
  const poll = (taskId: string, opts: Opts = {}) => rpc("tasks/get", { taskId }, { ...knows, ...opts });
  const report = (org: string) => ok("report_needed", { organization: org, tasks: [{ title: "Ready" }] });
  const MISSING = { status: 400, body: { error: { code: RPC_ERRORS.missing_capability, data: { requiredCapabilities: { extensions: { [MCP_TASKS]: {} } } } } } };

  it("is offered only to clients that know the extension", async () => {
    const longest = async (opts: Opts) => (await rpc("tools/list", {}, opts)).body.result.tools.find((t: Json) => t.name === "ask_for_work").inputSchema.properties.wait_s.maximum;
    expect([await longest({}), await longest(knows)]).toEqual([ASK_LIMITS.max_wait_s, 3600]);
    expect((await rpc("server/discover")).body.result.capabilities.extensions).toEqual({ [MCP_TASKS]: {} });
    const org = await orgWith(["ana"]);
    expect((await tool("ask_for_work", { organization: org, wait_s: 600 }, { accept: "application/json" })).content[0].text).toContain("validation_failed");
    expect((await wait(org, { wait_s: 3601 }, { accept: "application/json" })).content[0].text).toContain("validation_failed");
    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) expect(await rpc(method, { taskId: "x" }), method).toMatchObject(MISSING);
    expect(await rpc("subscriptions/listen", { notifications: { taskIds: ["x"] } })).toMatchObject(MISSING);
  });

  it("answers at once when there is work, or the call is refused", async () => {
    const org = await orgWith(["ana"]);
    await report(org);
    expect(await wait(org)).toMatchObject({ resultType: "complete", structuredContent: { outcome: "task", task: { title: "Ready" } } });
    expect(await wait(org, { queues: [] })).toMatchObject({ resultType: "complete", isError: true });
    expect((await wait(org, { dry_run: true })).content[0].text).toContain("dry_run_unsupported");
  });

  it("gives work to a poll, and the same work to any later one", async () => {
    const org = await orgWith(["ana"]);
    const { taskId, ...task } = await wait(org, { status: { note: "né" } });
    expect(task).toMatchObject({ resultType: "task", status: "working", ttlMs: 600_000 + 3_600_000 });
    expect((await poll(taskId)).body.result).toMatchObject({ resultType: "complete", taskId, status: "working", createdAt: task.createdAt });

    const { created } = await report(org);
    // Ready, but no one holds it until a poll is there to take it.
    expect((await ok("get_task", { organization: org, task: created[0].id })).state).toBe("open");
    const first = (await poll(taskId)).body.result;
    expect(first).toMatchObject({ status: "completed", result: { resultType: "complete", structuredContent: { outcome: "task", resumed: false, task: { id: created[0].id } } } });
    await report(org);
    expect((await poll(taskId)).body.result.result).toEqual(first.result);
    expect((await ok("list_my_leases", { organization: org })).leases).toHaveLength(1);
  });

  it("ends when its time is up, or when the caller may no longer ask", async () => {
    const org = await orgWith(["ana", "ben"]);
    const { taskId } = await wait(org);
    /** The same wait, begun earlier. */
    const begun = (ms: number) => {
      const asked = JSON.parse(atob(taskId.replaceAll("-", "+").replaceAll("_", "/"))) as Json;
      return btoa(JSON.stringify({ ...asked, since: asked.since - ms })).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    };
    expect((await poll(begun(599_000))).body.result.status).toBe("working");
    expect((await poll(begun(601_000))).body.result).toMatchObject({ status: "completed", result: { structuredContent: { outcome: "try_again_later" } } });
    expect((await poll(begun(4_200_001))).body.error.code).toBe(RPC_ERRORS.invalid_params);

    const { taskId: bens } = await wait(org, {}, { as: "ben" });
    await ok("remove_member", { organization: org, principal: "local:ben" }, { as: "owner" });
    expect((await poll(bens, { as: "ben" })).body.result).toMatchObject({ status: "completed", result: { isError: true } });
  });

  it("is known only to its caller, by an id the server gave", async () => {
    const org = await orgWith(["ana", "ben"]);
    const { taskId } = await wait(org);
    for (const [id, opts] of [[taskId, { as: "ben" }], ["made-up", {}], [btoa("made up"), {}], [btoa("{}"), {}]] as const) {
      for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) expect((await rpc(method, { taskId: id }, { ...knows, ...opts })).body.error, `${method} ${id}`).toMatchObject({ code: RPC_ERRORS.invalid_params, message: "Task not found" });
    }
    for (const method of ["tasks/update", "tasks/cancel"]) expect((await rpc(method, { taskId, inputResponses: {} }, knows)).body.result, method).toMatchObject({ resultType: "complete" });
    expect((await rpc("tasks/get", { taskId }, { ...knows, headers: { "mcp-name": "another" } })).body.error.code).toBe(RPC_ERRORS.header_mismatch);
  });

  it("is held as long as any call when what it asks is too long for an id", async () => {
    const org = await orgWith(["ana"]);
    const res = send("tools/call", { name: "ask_for_work", arguments: { organization: org, wait_s: 600, status: { capabilities: Array.from({ length: 60 }, (_, i) => `${"c".repeat(60)}${String(i)}`) } } }, knows);
    const stream = messages(await res);
    await report(org);
    expect(await stream.next()).toMatchObject({ result: { structuredContent: { outcome: "task" } } });
  });
});
