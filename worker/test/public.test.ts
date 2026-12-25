// Public organizations (PLAN §2.5), through the app: what people who are no members may do, and who pays.
import { SELF, createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { OPERATIONS, PRICES } from "@todospace/spec";
import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";
import { localLedgerAdmin } from "../src/providers/local.ts";
import { settled } from "./org/funds.ts";

const testEnv = env as unknown as Env;
const money = localLedgerAdmin(testEnv.DB);

const as = (name: string) => async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await SELF.fetch(`https://todospace.test${path}`, { method, headers: { authorization: `LocalDev ${name}`, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
};
const [ana, cy] = [as("ana"), as("cy")];

/** An organization ana made that is public, with one task. */
async function open() {
  const { id: org } = (await ana("POST", "/v1/organizations", { name: "Garden" })).body as { id: string };
  const at = (path: string) => `/v1/organizations/${org}/${path}`;
  const { created } = (await ana("POST", at("tasks"), { tasks: [{ title: "Mow" }] })).body as { created: { id: string }[] };
  expect((await ana("PUT", at("queues/default"), { outsiders: true })).status).toBe(200);
  const set = (visibility: string, name = "Garden") => ana("PUT", at("visibility"), { visibility, name });
  expect((await set("public")).body).toMatchObject({ id: org, visibility: "public", roles: ["owner"] });
  return { org, at, task: created[0]!.id, set };
}

describe("a public organization", () => {
  it("answers anyone signed in what is open to outsiders, and nothing else", async () => {
    const { org, at, task } = await open();
    const open_to = OPERATIONS.filter((o) => "outsiders" in o).map((o) => o.name).sort();
    expect(open_to).toEqual(["cancel_task", "get_task", "list_tasks", "report_needed"]);
    // Of the tasks there are, they see those they reported.
    expect((await cy("GET", at("tasks"))).body).toEqual({ tasks: [], next: null });
    expect((await cy("GET", at(`tasks/${task}`))).status).toBe(404);
    for (const path of ["members", "workers", "events", "alerts", "usage", "policies", "export", "blocked-reporters", "alert-topic", "outstanding", "flow", "forecast", "queues", "capabilities", "search?text=mow", `tasks/${task}/notes`, `tasks/${task}/attempts`, `tasks/${task}/explanation`, `tasks/${task}/graph`]) expect((await cy("GET", at(path))).body.error, path).toMatchObject({ code: "not_a_member", reason: "for_members", organization: org });
    expect((await cy("POST", at("work/ask"), {})).status).toBe(403);
    for (const [method, path] of [["PUT", "visibility"], ["POST", `tasks/${task}/accept`], ["PATCH", `tasks/${task}`], ["POST", `tasks/${task}/done`], ["POST", `tasks/${task}/reopen`]] as const) expect((await cy(method, at(path), path === "visibility" ? { visibility: "private" } : {})).body.error, path).toMatchObject({ code: "not_a_member" });
    expect((await SELF.fetch(`https://todospace.test${at("tasks")}`)).status).toBe(401);
  });

  it("answers no more once it is private again, or deleted, than one that does not exist", async () => {
    const { org, at, set } = await open();
    await ana("PUT", at("deletion"), { name: "Garden" });
    const refused = (await cy("GET", at("tasks"))).body.error;
    expect(refused).toEqual({ ...(await cy("GET", "/v1/organizations/org_other/tasks")).body.error, organization: org, message: `local:cy is not a member of ${org}` });
    await ana("DELETE", at("deletion"));
    expect((await cy("GET", at("tasks"))).status).toBe(200);
    await set("private");
    expect((await cy("GET", at("tasks"))).body.error).toEqual(refused);
    expect(((await ana("GET", at("member-changes"))).body.changes as { type: string; visibility?: string }[]).filter((c) => c.type === "organization.visibility_set").map((c) => c.visibility)).toEqual(["private", "public"]);
  });

  it("is made public only by its name", async () => {
    const { set } = await open();
    await set("private");
    expect((await set("public", "Yard")).body.error).toMatchObject({ code: "conflict", reason: "wrong_name" });
    expect((await set("public", "Garden")).body).toMatchObject({ visibility: "public" });
  });

  it("lets outsiders do what their credential allows, and no more", async () => {
    const { at } = await open();
    expect((await cy("GET", at("tasks"), undefined, { "x-localdev-scopes": "tasks:report" })).body.error).toMatchObject({ code: "forbidden", reason: "missing_scope" });
    expect((await cy("POST", at("tasks"), { tasks: [{ title: "Rake" }] }, { "x-localdev-scopes": "tasks:report" })).status).toBe(200);
  });

  it("has outsiders pay for what they do, and nobody for them", async () => {
    const { org, at } = await open();
    await settled(org);
    const before = (await ana("GET", at("usage"))).body.by_sku;
    await money.setBalance("local:cy", 0);
    expect((await cy("POST", at("tasks"), { tasks: [{ title: "Rake" }] })).body.error).toMatchObject({ code: "payment_required", reason: "allowance_exhausted", message: expect.stringContaining("local:cy, who pays for this call") });
    await money.setBalance("local:cy", 100_000);
    const { created } = (await cy("POST", at("tasks"), { tasks: [{ title: "Rake" }] })).body as { created: { id: string }[] };
    expect((await cy("GET", at(`tasks/${created[0]!.id}`))).body).toMatchObject({ by_outsider: true, reported_by: "local:cy" });
    await settled(org);
    expect(await money.balance("local:cy")).toBe(100_000 - PRICES.funds.microdollars - PRICES.write_call.microdollars - PRICES.task_report.microdollars - PRICES.read_call.microdollars);
    expect((await ana("GET", at("usage"))).body.by_sku).toEqual(before);
    // Nothing is kept that nobody pays for keeping; what they reported is still theirs to take back.
    await ana("DELETE", at("payer"));
    expect((await cy("POST", at("tasks"), { tasks: [{ title: "Dig" }] })).body.error).toMatchObject({ code: "payment_required", reason: "no_payer" });
    expect((await cy("POST", at(`tasks/${created[0]!.id}/cancel`), {})).status).toBe(200);
  });

  it("counts outsiders' calls apart from its members'", async () => {
    const { org, at } = await open();
    const keys: string[] = [];
    const limiter = { limit: async ({ key }: { key: string }) => ({ success: keys.push(key) > 0 }) } as unknown as RateLimit;
    for (const who of ["ana", "cy"]) await app.fetch(new Request(`https://todospace.test${at("tasks")}`, { headers: { authorization: `LocalDev ${who}` } }), { ...testEnv, ORGANIZATION_RATE: limiter }, createExecutionContext());
    expect(keys).toEqual([`https://todospace.test ${org}`, `https://todospace.test those who are no members of ${org}`]);
  });
});
