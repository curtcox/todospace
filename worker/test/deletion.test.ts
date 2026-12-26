// Deleting an organization (PLAN §11): out of use at once, brought back whole within the time it is
// kept, and after that erased, from the directory and from its own object.
import { SELF, env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS, DELETED_KEPT_DAYS, createClient, readExport } from "@todospace/spec";
import { eraseDeleted } from "../src/directory/deletion.ts";
import { device, ownerDevice } from "./dba-device.ts";
import { askNow, eraseTime, leftIn } from "./org/erase.ts";
import { stubOfOrg } from "./org/funds.ts";
import { pageMade } from "./org/public.ts";

const { DB } = env as unknown as { DB: D1Database };
const as = (name: string) => createClient({ baseUrl: "https://todospace.test", headers: { authorization: `LocalDev ${name}` }, fetch: (url, init) => SELF.fetch(url as string, init as RequestInit) as unknown as Promise<Response> });
const [ana, bo] = [as("ana"), as("bo")];
const GONE = { code: "not_found", body: { reason: "organization_deleted" } };

/** An organization of ana's with bo in it, a task, and an open invitation. */
async function garden() {
  const { id: organization } = await ana.call("create_organization", { name: "Garden" });
  const { code } = await ana.call("invite_member", { organization, roles: ["worker"] });
  await bo.call("accept_invitation", { code });
  const open = await ana.call("invite_member", { organization, roles: ["worker"] });
  await ana.call("report_needed", { organization, tasks: [{ title: "Dig" }] });
  await ana.call("set_visibility", { organization, visibility: "public", name: "Garden" });
  await pageMade(organization);
  return { organization, open: open.code, remove: () => ana.call("delete_organization", { organization, name: "Garden" }) };
}

/** Rows the directory has that name the organization, in each table with such a column. */
async function rowsOf(organization: string): Promise<number[]> {
  const { results } = await DB.prepare("SELECT m.name FROM sqlite_master m WHERE m.type = 'table' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) c WHERE c.name = 'organization')").all<{ name: string }>();
  return Promise.all(results.map(async ({ name }) => (await DB.prepare(`SELECT COUNT(*) AS n FROM ${name} WHERE organization = ?`).bind(organization).first<{ n: number }>())!.n));
}

/** Go on so many days, and have the organization's object wake. */
async function daysLater(organization: string, days: number) {
  vi.setSystemTime(Date.now() + days * DAY_MS);
  await runDurableObjectAlarm(stubOfOrg(organization));
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a deleted organization", () => {
  it("is out of use at once, for everyone, but for its owners to export and bring back", async () => {
    const { organization, open, remove } = await garden();
    const deleted = await remove();
    expect(deleted).toMatchObject({ id: organization, name: "Garden", deleted_by: "local:ana" });
    expect(Date.parse(deleted.erased_at) - Date.parse(deleted.deleted_at)).toBe(DELETED_KEPT_DAYS * DAY_MS);

    await expect(bo.call("ask_for_work", { organization })).rejects.toMatchObject(GONE);
    await expect(ana.call("list_tasks", { organization })).rejects.toMatchObject(GONE);
    await expect(ana.call("start_paying", { organization })).rejects.toMatchObject(GONE);
    await expect(as("cy").call("accept_invitation", { code: open })).rejects.toMatchObject({ code: "not_found", body: { reason: "invitation_unknown" } });
    await expect(as("cy").call("list_tasks", { organization })).rejects.toMatchObject({ code: "not_a_member" });
    await expect(bo.call("restore_organization", { organization })).rejects.toMatchObject({ code: "forbidden" });
    await expect(remove()).rejects.toMatchObject({ code: "conflict", body: { reason: "already_deleted" } });

    const mine = await ana.call("list_my_organizations", {});
    expect(mine.organizations.map((o) => o.id)).not.toContain(organization);
    expect(mine.deleted).toContainEqual(deleted);
    expect(await bo.call("list_my_organizations", {}).then((l) => [...l.organizations, ...l.deleted].filter((o) => o.id === organization))).toEqual([]);

    // Kept for owners, at nobody's cost.
    const whole = await readExport(ana, organization);
    expect(whole.tasks.map((t) => t.title)).toEqual(["Dig"]);
    expect(whole.organization.payer).toBe("local:ana");
    expect(whole.member_changes.at(-1)).toMatchObject({ type: "organization.deleted", actor: "local:ana" });
  });

  it("comes back as it was", async () => {
    const { organization, open, remove } = await garden();
    await remove();
    expect(await ana.call("restore_organization", { organization })).toMatchObject({ id: organization, name: "Garden", roles: ["owner"] });
    expect(await bo.call("ask_for_work", { organization })).toMatchObject({ outcome: "task", task: { title: "Dig" } });
    expect((await ana.call("get_usage", { organization })).payer).toBe("local:ana");
    expect((await as("cy").call("accept_invitation", { code: open })).id).toBe(organization);
    expect((await ana.call("list_member_changes", { organization })).changes.map((c) => c.type)).toEqual(expect.arrayContaining(["organization.deleted", "organization.restored"]));
    await expect(ana.call("restore_organization", { organization })).rejects.toMatchObject({ code: "conflict", body: { reason: "not_deleted" } });
    // Its object still wakes, finds it is not deleted, and leaves it alone.
    await daysLater(organization, DELETED_KEPT_DAYS);
    expect(await eraseTime(organization)).toBeNull();
    expect((await ana.call("list_tasks", { organization })).tasks.length).toBe(1);
  });

  it("is deleted only by its name, by an owner", async () => {
    const { organization } = await garden();
    await expect(ana.call("delete_organization", { organization, name: "Gardens" })).rejects.toMatchObject({ code: "conflict", body: { reason: "wrong_name" } });
    await expect(bo.call("delete_organization", { organization, name: "Garden" })).rejects.toMatchObject({ code: "forbidden" });
    expect(await eraseTime(organization)).toBeNull();
    expect((await ana.call("list_tasks", { organization })).tasks.length).toBe(1);
  });

  it("answers a retry with the same key as it did at first", async () => {
    const { organization } = await garden();
    const remove = () => ana.call("delete_organization", { organization, name: "Garden" }, { idempotencyKey: `delete-${organization}` });
    expect(await remove()).toEqual(await remove());
  });
});

describe("erasing a deleted organization", () => {
  it("waits for the last day, and leaves nothing", async () => {
    const [{ organization, remove }, other] = [await garden(), await garden()];
    await remove();
    await daysLater(organization, DELETED_KEPT_DAYS - 1);
    expect((await leftIn(organization)).tables).toBeGreaterThan(0);
    expect((await ana.call("list_my_organizations", {})).deleted.map((o) => o.id)).toContain(organization);

    await daysLater(organization, 1);
    expect(await rowsOf(organization)).toEqual([0, 0, 0, 0]);
    expect(await leftIn(organization)).toEqual({ tables: 0, alarm: null });
    await expect(ana.call("restore_organization", { organization })).rejects.toMatchObject({ code: "not_a_member" });
    expect((await ana.call("list_my_organizations", {})).deleted.map((o) => o.id)).not.toContain(organization);
    // Another keeps all it has.
    expect((await rowsOf(other.organization)).every((n) => n > 0)).toBe(true);
    expect((await ana.call("list_tasks", { organization: other.organization })).tasks.length).toBe(1);
  });

  it("counts from the last deletion, when it was brought back between", async () => {
    const { organization, remove } = await garden();
    await remove();
    await ana.call("restore_organization", { organization });
    await remove();
    // Though its object asks before that is due.
    await askNow(organization);
    await runDurableObjectAlarm(stubOfOrg(organization));
    expect(await eraseTime(organization)).toBeGreaterThan(Date.now() + (DELETED_KEPT_DAYS - 1) * DAY_MS);
    expect((await rowsOf(organization)).every((n) => n > 0)).toBe(true);
  });

  it("cannot be undone once it is due, though it has not begun", async () => {
    const { organization, remove } = await garden();
    await remove();
    vi.setSystemTime(Date.now() + DELETED_KEPT_DAYS * DAY_MS);
    await expect(ana.call("restore_organization", { organization })).rejects.toMatchObject({ code: "conflict", body: { reason: "not_deleted" } });
  });

  it("is finished after being cut short, and tried again when the directory does not answer", async () => {
    const { organization, remove } = await garden();
    await remove();
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const batch = vi.spyOn(Object.getPrototypeOf(DB) as D1Database, "batch").mockRejectedValue(new Error("down"));
    await daysLater(organization, DELETED_KEPT_DAYS);
    batch.mockRestore();
    expect(said).toHaveBeenCalled();
    expect(await eraseTime(organization)).toBeGreaterThan(Date.now());
    expect((await leftIn(organization)).tables).toBeGreaterThan(0);
    // As if the directory's rows had gone, and the object had stopped before its own.
    expect(await eraseDeleted(DB, organization, Date.now())).toEqual({ erased: true, at: null });
    await askNow(organization);
    await runDurableObjectAlarm(stubOfOrg(organization));
    expect(await leftIn(organization)).toEqual({ tables: 0, alarm: null });
  });
});

describe("permission to delete", () => {
  it("is a grant of its own, and needs a fresh approval", async () => {
    const owner = await ownerDevice("ana");
    const org = (await owner.call("POST", "/v1/organizations", { name: "Ops" })).body.id as string;
    const path = `/v1/organizations/${org}/deletion`;
    const policies = await device("ana", { grants: [{ actions: ["todospace:admin:policies"], require: { step_up: true } }] });
    expect((await policies.call("PUT", path, { name: "Ops" })).body.error).toMatchObject({ code: "forbidden", reason: "missing_scope" });
    const asking = await device("ana", { grants: [{ actions: ["todospace:admin:delete"], require: { step_up: true } }] });
    expect((await asking.call("PUT", path, { name: "Ops" })).body.error).toMatchObject({ code: "step_up_required", reason: "approval_pending" });
  });
});
