// Hearing over MCP that a resource changed (PLAN §8.3).
import { describe, expect, it } from "vitest";
import { MCP_META, MCP_RESOURCES, RPC_ERRORS, resourceUri } from "@todospace/spec";
import { bearer, revokeAtIssuer, sendEvent } from "./dba-device.ts";
import { type Json, send, rpc, ok, orgWith, messages } from "./mcp-client.ts";

describe("subscriptions/listen", () => {
  it("says when a watched resource changes, and ends for someone removed", async () => {
    const org = await orgWith(["ana", "watcher"]);
    const { created } = await ok("report_needed", { organization: org, tasks: [{ key: "a", title: "First" }, { title: "Then", after: ["a"] }] });
    const [first, then] = created.map((c: Json) => `todospace://org/${org}/task/${c.id}`);
    const stream = messages(await send("subscriptions/listen", { notifications: { toolsListChanged: true, resourceSubscriptions: [then, first, "file:///x", resourceUri(MCP_RESOURCES.summary, "org_other")] } }, { as: "watcher" }));
    const about = { _meta: { [MCP_META.subscriptionId]: 7 } };
    expect(await stream.next()).toEqual({ jsonrpc: "2.0", method: "notifications/subscriptions/acknowledged", params: { notifications: { resourceSubscriptions: [then, first] }, ...about } });
    // Finishing the first task unblocks the second: both have changed, though only one was touched.
    const { lease } = await ok("ask_for_work", { organization: org });
    expect(await stream.next()).toEqual({ jsonrpc: "2.0", method: "notifications/resources/updated", params: { uri: first, ...about } });
    await ok("report_done", { organization: org, lease: lease.id, fence: lease.fence, outcome: "done" });
    expect([(await stream.next())?.params.uri, (await stream.next())?.params.uri]).toEqual([then, first]);
    await ok("remove_member", { organization: org, principal: "local:watcher" }, { as: "owner" });
    await report2(org);
    expect(await stream.next()).toMatchObject({ id: 7, result: { resultType: "complete", ...about } });
    expect(await stream.next()).toBeNull();
  }, 15_000);

  it("ends when the credential it was opened with is revoked", async () => {
    const owner = await bearer("ana");
    const org = (await owner.call("POST", "/v1/organizations", { name: "Ops" })).body.id as string;
    const [watcher, reporter] = await Promise.all([bearer("ana"), bearer("ana")]);
    const uri = resourceUri(MCP_RESOURCES.summary, org);
    const stream = messages(await send("subscriptions/listen", { notifications: { resourceSubscriptions: [uri] } }, { headers: watcher.headers }));
    expect((await stream.next())?.params.notifications).toEqual({ resourceSubscriptions: [uri] });
    await sendEvent(await revokeAtIssuer(watcher.id));
    expect((await reporter.call("POST", `/v1/organizations/${org}/tasks`, { tasks: [{ title: "Not for them" }] })).status).toBe(200);
    expect(await stream.next()).toMatchObject({ id: 7, result: { resultType: "complete" } });
  }, 15_000);
  const report2 = (org: string) => ok("report_needed", { organization: org, tasks: [{ title: "Not for them" }] });

  it("refuses a filter it cannot read, or one too long", async () => {
    for (const notifications of [undefined, { resourceSubscriptions: "x" }, { resourceSubscriptions: Array.from({ length: 51 }, (_, i) => `x${String(i)}`) }]) {
      expect((await rpc("subscriptions/listen", { notifications })).body.error.code).toBe(RPC_ERRORS.invalid_params);
    }
  });
});
