// An organization's export through the app: what the directory adds, who may have it, and that it is
// not held back for want of money. The organization's own lists are in worker/test/org/export.test.ts.
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { EXPORT, PRICES, createClient, readExport, validate } from "@todospace/spec";

const { DB } = env as unknown as { DB: D1Database };
const as = (name: string) => createClient({ baseUrl: "https://todospace.test", headers: { authorization: `LocalDev ${name}` }, fetch: (url, init) => SELF.fetch(url as string, init as RequestInit) as unknown as Promise<Response> });
const ana = as("ana");

async function shared() {
  const { id: organization } = await ana.call("create_organization", { name: "Garden" });
  const invited = await ana.call("invite_member", { organization, roles: ["worker"] });
  await as("bo").call("accept_invitation", { code: invited.code });
  const open = await ana.call("invite_member", { organization, roles: ["manager"] });
  await ana.call("report_needed", { organization, tasks: [{ title: "Dig" }, { title: "Plant" }] });
  return { organization, open };
}

describe("an organization's export", () => {
  it("is one document, as its schema says, with who belongs and what was changed", async () => {
    const { organization, open } = await shared();
    const told: number[] = [];
    const whole = await readExport(ana, organization, (n) => told.push(n));
    expect(validate(EXPORT, whole).problems).toEqual([]);
    expect(whole).toMatchObject({ format: "todospace-export", version: 1, organization: { id: organization, name: "Garden", created_by: "local:ana", payer: "local:ana" }, paused: null });
    expect(whole.members.map((m) => m.principal)).toEqual(["local:ana", "local:bo"]);
    expect(whole.invitations.map((i) => i.id)).toEqual([open.id]);
    expect(JSON.stringify(whole)).not.toContain(open.code);
    expect(whole.member_changes.map((c) => c.type)).toEqual(["organization.created", "invitation.made", "member.joined", "invitation.made"]);
    expect(whole.tasks.map((t) => t.title)).toEqual(["Dig", "Plant"]);
    expect(told.length).toBe(1);
    expect(told[0]).toBeGreaterThan(8);
  });

  it("is the same read an item at a time", async () => {
    const { organization } = await shared();
    const whole = await readExport(ana, organization);
    const slowly = await readExport({ call: (name, input, options) => ana.call(name, { ...input, limit: 1 } as typeof input, options) }, organization);
    // Reading it is itself spending.
    expect({ ...slowly, at: "", spending: [] }).toEqual({ ...whole, at: "", spending: [] });
  });

  it("is for owners", async () => {
    const { organization } = await shared();
    await expect(as("bo").call("export_organization", { organization })).rejects.toMatchObject({ code: "forbidden" });
    await expect(as("eve").call("export_organization", { organization })).rejects.toMatchObject({ code: "not_a_member" });
  });

  it("costs a call for each page, and is answered though nobody pays", async () => {
    const { organization } = await shared();
    const spent = async () => (await ana.call("get_usage", { organization })).spent_microdollars;
    const before = await spent();
    await ana.call("export_organization", { organization });
    expect(await spent()).toBe(before + PRICES.read_call.microdollars);
    await ana.call("stop_paying", { organization });
    await expect(ana.call("list_tasks", { organization })).rejects.toMatchObject({ code: "payment_required" });
    expect((await readExport(ana, organization)).tasks.length).toBe(2);
  });

  it("knows of every directory table with an organization's rows", async () => {
    const { results } = await DB.prepare("SELECT m.name FROM sqlite_master m WHERE m.type = 'table' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) c WHERE c.name = 'organization') ORDER BY 1").all<{ name: string }>();
    // public_pages has a copy of tasks that are in it.
    expect(results.map((r) => r.name)).toEqual(["directory_events", "invitations", "memberships", "public_pages"]);
  });
});
