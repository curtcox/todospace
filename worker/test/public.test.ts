// Public organizations (PLAN §2.5), through the app: what people who are no members may do, and who pays.
import { SELF, createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { OPERATIONS, PRICES, type Visibility } from "@todospace/spec";
import { keepPage } from "../src/directory/public.ts";
import { setVisibility } from "../src/directory/organizations.ts";
import type { Env } from "../src/env.ts";
import { plainWrite } from "../src/idempotency.ts";
import { app } from "../src/index.ts";
import { localLedgerAdmin } from "../src/providers/local.ts";
import { daysKept, settled } from "./org/funds.ts";
import { pageDue, pageMade } from "./org/public.ts";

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

/** The page as someone sees it who is not signed in. */
const visit = async (org: string) => {
  const res = await SELF.fetch(`https://todospace.test/v1/public/${org}`);
  return { status: res.status, robots: res.headers.get("x-robots-tag"), body: (await res.json()) as any };
};
/** Change what the directory says, and tell the organization nothing. */
const turn = (org: string, visibility: Visibility) => setVisibility(testEnv.DB, plainWrite(testEnv.DB), org, "local:ana", visibility, { by: "local:ana", credential: "localdev", now: Date.now() });

describe("the page anyone may read", () => {
  it("has the tasks, and nothing of who does them or how", async () => {
    const { org, at, task } = await open();
    const report = async (body: unknown) => ((await ana("POST", at("tasks"), { tasks: [body] })).body.created as { id: string }[])[0]!.id;
    const secretly = "SECRETLY";
    const ext = { source: secretly, id: secretly };
    const rich = await report({ title: "Dig", body: "Two spades deep", queue: "beds", after: [task], after_external: [ext], external: { source: secretly, id: "2" }, tags: [secretly], needs: [secretly], importance: 5, est: { p50: 3 } });
    await ana("POST", at(`tasks/${rich}/notes`), { text: secretly });
    const theirs = (await cy("POST", at("tasks"), { tasks: [{ title: "SECRETLY offered" }] })).body.created[0].id as string;
    await ana("POST", at("tasks"), { tasks: [{ title: "After it", after: [theirs] }] });
    const declined = (await cy("POST", at("tasks"), { tasks: [{ title: "SECRETLY declined" }] })).body.created[0].id as string;
    expect((await ana("POST", at(`tasks/${declined}/cancel`), { reason: secretly })).status).toBe(200);
    const done = await report({ title: "Rake" });
    expect((await ana("POST", at(`tasks/${done}/done`), { notes: secretly, evidence: [{ kind: "url", ref: `https://example.test/${secretly}` }] })).body).toEqual({ finished: done });
    const { lease } = (await ana("POST", at("work/ask"), {})).body;
    expect(lease).toBeDefined();
    await pageMade(org);

    const { status, robots, body } = await visit(org);
    expect([status, robots]).toEqual([200, "noindex"]);
    expect(body).toMatchObject({ id: org, name: "Garden", page: { totals: { open: 2, leased: 1, decomposed: 0, done_lately: 1 }, takes_reports: ["default"] } });
    const { unfinished, finished } = body.page;
    expect(unfinished.map((t: { title: string }) => t.title)).toEqual(["After it", "Dig", "Mow"]);
    expect(unfinished[0].after).toEqual([]);
    expect(unfinished[1]).toEqual({ id: rich, queue: "beds", title: "Dig", body: "Two spades deep", cut: false, state: "open", view: "blocked", after: [task], done_at: null });
    expect(unfinished[2]).toMatchObject({ state: "leased", view: null });
    expect(finished).toEqual([expect.objectContaining({ id: done, title: "Rake", state: "done", done_at: expect.any(String) })]);
    // The task cy offered would say who reported it; nobody is on the page at all.
    // What is random in an id may spell a name, such as ANA.
    expect(JSON.stringify(body).replace(/(?<=_)[0-9A-HJKMNP-TV-Z]{26}/g, "")).not.toMatch(/SECRETLY|local:|ana|"cy|lease_|ls_/i);

    await ana("POST", at(`tasks/${theirs}/accept`), {});
    await pageMade(org);
    expect((await visit(org)).body.page.unfinished.map((t: { id: string }) => t.id)).toContain(theirs);
  });

  it("is made again only after a change, and not at once", async () => {
    const { org, at } = await open();
    await pageMade(org);
    expect(await pageDue(org)).toEqual({ page_on: 1, page_at: null });
    const { made_at } = (await visit(org)).body.page;
    await ana("GET", at("tasks"));
    expect((await pageDue(org)).page_at).toBeNull();
    await ana("POST", at("tasks"), { tasks: [{ title: "Dig" }] });
    expect((await pageDue(org)).page_at).toBe(Date.parse(made_at) + 15 * 60_000);
    expect((await visit(org)).body.page.unfinished).toHaveLength(1);
  });

  it("is gone at once when the organization is private, deleted or unpaid, as if there were none", async () => {
    const { org, at, set } = await open();
    const none = async () => {
      const { status, body } = await visit(org);
      expect([status, body.error]).toEqual([404, { ...(await visit("org_other")).body.error, message: `no public organization ${org}` }]);
    };
    await pageMade(org);
    await ana("DELETE", at("payer"));
    await none();
    expect((await set("public")).body.error).toMatchObject({ code: "payment_required", reason: "no_payer" });
    await ana("PUT", at("payer"));
    await ana("PUT", at("deletion"), { name: "Garden" });
    await none();
    await pageMade(org);
    await ana("DELETE", at("deletion"));
    expect((await visit(org)).body.page.unfinished).toHaveLength(1);
    // It is made again, though the organization found itself deleted meanwhile.
    expect((await pageDue(org)).page_on).toBe(1);
    await set("private");
    await none();
    expect(await pageDue(org)).toEqual({ page_on: 0, page_at: null });
    // Nothing was kept of it, for when it is public again.
    await turn(org, "public");
    expect((await visit(org)).body).toEqual({ id: org, name: "Garden", page: null });
  });

  it("is not kept when the organization turned private while it was made", async () => {
    const { org, set } = await open();
    await pageMade(org);
    const { page } = (await visit(org)).body;
    await set("private");
    await keepPage(testEnv.DB, org, page, Date.now());
    await turn(org, "public");
    expect((await visit(org)).body.page).toBeNull();
  });

  it("is made no more once the directory says it is private, though the organization was not told", async () => {
    const { org } = await open();
    await pageMade(org);
    await turn(org, "private");
    await pageMade(org);
    expect(await pageDue(org)).toEqual({ page_on: 0, page_at: null });
  });

  it("is paid for by the organization, by the month and each time it is made", async () => {
    const { org, at, set } = await open();
    const units = async (sku: string) => ((await ana("GET", at("usage"))).body.by_sku as { sku: string; units: number }[]).find((s) => s.sku === sku)?.units ?? 0;
    await pageMade(org);
    await daysKept(org, 31);
    expect([await units("public_org_month"), await units("forecast")]).toEqual([1, 1]);
    await set("private");
    await daysKept(org, 31);
    expect([await units("public_org_month"), await units("storage_month")]).toEqual([1, 2]);
  });

  it("leaves out texts there is no room for", async () => {
    const { org, at } = await open();
    const body = "é".repeat(20_000);
    await ana("POST", at("tasks"), { tasks: Array.from({ length: 14 }, (_, i) => ({ title: `T${String(i)}`, body })) });
    await pageMade(org);
    const { unfinished } = (await visit(org)).body.page as { unfinished: { body: string; cut: boolean }[] };
    expect(unfinished.map((t) => t.cut)).toEqual([...Array<boolean>(12).fill(false), true, true, false]);
    expect(unfinished[0]!.body).toBe(body);
    expect(unfinished[12]!.body).toBe("");
  });
});
