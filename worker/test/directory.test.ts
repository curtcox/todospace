// The directory (worker/src/directory) through the app: organizations, invitations, and the
// tenant boundary every operation naming an organization passes.
import { SELF, env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { IDEMPOTENCY_HEADER, type ReplyOf } from "@todospace/spec";
import { accept, invite } from "../src/directory/invitations.ts";
import { createOrganization } from "../src/directory/organizations.ts";
import { keyedWrite, plainWrite, replay } from "../src/idempotency.ts";

const db = (env as unknown as { DB: D1Database }).DB;

async function call(who: string, method: string, path: string, body?: unknown, key?: string): Promise<{ status: number; body: Record<string, any> }> {
  const res = await SELF.fetch(`https://todospace.test${path}`, {
    method,
    headers: { authorization: `LocalDev ${who}`, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(key !== undefined ? { [IDEMPOTENCY_HEADER]: key } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

async function newOrg(owner: string, name = "Acme"): Promise<string> {
  const r = await call(owner, "POST", "/v1/organizations", { name });
  expect(r.status).toBe(200);
  return (r.body as ReplyOf<"create_organization">).id;
}

async function join(owner: string, org: string, who: string, roles: string[]): Promise<void> {
  const inv = await call(owner, "POST", `/v1/organizations/${org}/invitations`, { roles });
  expect(inv.status).toBe(200);
  expect((await call(who, "POST", "/v1/invitations/accept", { code: inv.body.code })).status).toBe(200);
}

describe("organizations", () => {
  it("are made by create_organization, with the caller as owner, and listed for their members only", async () => {
    const r = await call("ana", "POST", "/v1/organizations", { name: "Acme" });
    expect(r.body).toEqual({ id: expect.stringMatching(/^org_[0-9A-Z]{26}$/), name: "Acme", visibility: "private", roles: ["owner"], queues: null, capabilities: null, created_at: expect.any(String) });
    const second = await newOrg("ana", "Beta");
    expect((await call("ana", "GET", "/v1/organizations")).body.organizations.map((o: { id: string }) => o.id)).toEqual([r.body.id, second]);
    expect((await call("bo", "GET", "/v1/organizations")).body).toEqual({ organizations: [], deleted: [] });
  });
});

describe("the tenant boundary", () => {
  it("refuses non-members, and an organization that does not exist, alike", async () => {
    const org = await newOrg("ana");
    for (const target of [org, "org_nosuchorganization"]) {
      const r = await call("eve", "GET", `/v1/organizations/${target}/tasks`);
      expect(r.status).toBe(403);
      expect(r.body.error).toMatchObject({ code: "not_a_member", organization: target });
    }
    expect((await call("eve", "POST", `/v1/organizations/${org}/tasks?dry_run=1`, { tasks: [{ title: "T" }] })).status).toBe(403);
    expect((await call("ana", "GET", `/v1/organizations/${org}/tasks`)).status).toBe(200);
  });

  it("gives members only what their roles allow", async () => {
    const org = await newOrg("ana");
    await join("ana", org, "mia", ["manager"]);
    await join("ana", org, "bot", ["worker"]);
    expect((await call("mia", "GET", `/v1/organizations/${org}/outstanding`)).status).toBe(200);
    const refused = await call("mia", "POST", `/v1/organizations/${org}/work/ask`, {});
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ code: "forbidden", reason: "role_lacks_scope", scope: "todospace:work:ask", roles: ["manager"] });
    expect((await call("bot", "POST", `/v1/organizations/${org}/work/ask`, {})).body).toMatchObject({ outcome: "try_again_later" });
    expect((await call("bot", "POST", `/v1/organizations/${org}/invitations`, { roles: ["owner"] })).body.error).toMatchObject({ reason: "role_lacks_scope" });
  });
});

describe("invitations", () => {
  it("let one person join with the roles named, once", async () => {
    const org = await newOrg("ana");
    const inv = await call("ana", "POST", `/v1/organizations/${org}/invitations`, { roles: ["worker", "manager"], expires_in_h: 2 });
    expect(inv.body).toEqual({ id: expect.stringMatching(/^ivt_/), code: expect.stringMatching(/^inv_[0-9A-Z]{32}$/), roles: ["manager", "worker"], queues: null, capabilities: null, expires_at: expect.any(String) });

    const joined = await call("bo", "POST", "/v1/invitations/accept", { code: inv.body.code });
    expect(joined.body).toMatchObject({ id: org, name: "Acme", roles: ["manager", "worker"] });
    const again = await call("cy", "POST", "/v1/invitations/accept", { code: inv.body.code });
    expect(again.status).toBe(404);
    expect(again.body.error).toMatchObject({ code: "not_found", reason: "invitation_unknown" });

    const members = await call("ana", "GET", `/v1/organizations/${org}/members`);
    expect(members.body.members.map((m: { principal: string; roles: string[] }) => [m.principal, m.roles])).toEqual([
      ["local:ana", ["owner"]],
      ["local:bo", ["manager", "worker"]],
    ]);
  });

  it("stay unused when a member tries one, and are refused once expired or unknown", async () => {
    const org = await newOrg("ana");
    const inv = await call("ana", "POST", `/v1/organizations/${org}/invitations`, { roles: ["worker"] });
    const self = await call("ana", "POST", "/v1/invitations/accept", { code: inv.body.code });
    expect(self.status).toBe(409);
    expect(self.body.error).toMatchObject({ reason: "already_member" });
    expect((await call("bo", "POST", "/v1/invitations/accept", { code: inv.body.code })).status).toBe(200);
    expect((await call("bo", "POST", "/v1/invitations/accept", { code: "inv_00000000000000000000000000000000" })).status).toBe(404);

    const now = Date.now();
    const old = await invite(db, plainWrite(db), org, { roles: ["worker"], queues: null, capabilities: null }, now + 1000, { by: "local:ana", credential: "localdev", now });
    await expect(accept(db, plainWrite(db), old.code, { id: "local:cy", kind: "human", displayName: "cy" }, { by: "local:cy", credential: "localdev", now: now + 1000 })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("owners", () => {
  const member = (org: string, principal: string) => `/v1/organizations/${org}/members/${encodeURIComponent(principal)}`;

  it("list open invitations without their codes, and revoke one so its code stops working", async () => {
    const org = await newOrg("ana");
    const kept = await call("ana", "POST", `/v1/organizations/${org}/invitations`, { roles: ["worker"] });
    const revoked = await call("ana", "POST", `/v1/organizations/${org}/invitations`, { roles: ["manager"] });
    expect(kept.body.id).toMatch(/^ivt_[0-9A-Z]{26}$/);
    const listed = await call("ana", "GET", `/v1/organizations/${org}/invitations`);
    expect(listed.body.invitations.map((i: { id: string }) => i.id)).toEqual([kept.body.id, revoked.body.id]);
    expect(JSON.stringify(listed.body)).not.toContain(kept.body.code);

    expect((await call("ana", "DELETE", `/v1/organizations/${org}/invitations/${revoked.body.id}`)).body).toEqual({ revoked: revoked.body.id });
    expect((await call("bo", "POST", "/v1/invitations/accept", { code: revoked.body.code })).status).toBe(404);
    expect((await call("ana", "DELETE", `/v1/organizations/${org}/invitations/${revoked.body.id}`)).status).toBe(404);
    expect((await call("ana", "GET", `/v1/organizations/${org}/invitations`)).body.invitations.map((i: { id: string }) => i.id)).toEqual([kept.body.id]);

    // Another organization's owner cannot revoke it, even knowing its id.
    const other = await newOrg("eve");
    expect((await call("eve", "DELETE", `/v1/organizations/${other}/invitations/${kept.body.id}`)).status).toBe(404);
    expect((await call("bo", "POST", "/v1/invitations/accept", { code: kept.body.code })).status).toBe(200);
  });

  it("change a member's roles, and the change applies to their next call", async () => {
    const org = await newOrg("ana");
    await join("ana", org, "bo", ["worker"]);
    expect((await call("bo", "POST", `/v1/organizations/${org}/work/ask`, {})).status).toBe(200);
    const r = await call("ana", "PUT", `${member(org, "local:bo")}/roles`, { roles: ["manager", "manager"] });
    expect(r.body).toMatchObject({ principal: "local:bo", roles: ["manager"] });
    expect((await call("bo", "POST", `/v1/organizations/${org}/work/ask`, {})).status).toBe(403);
    expect((await call("ana", "PUT", `${member(org, "local:nobody")}/roles`, { roles: ["worker"] })).body.error).toMatchObject({ code: "not_found", reason: "no_such_member" });
  });

  it("remove a member, whose calls are refused from then on", async () => {
    const org = await newOrg("ana");
    await join("ana", org, "bo", ["worker"]);
    expect((await call("ana", "DELETE", member(org, "local:bo"))).body).toEqual({ removed: "local:bo" });
    expect((await call("bo", "GET", `/v1/organizations/${org}/tasks`)).body.error).toMatchObject({ code: "not_a_member" });
    expect((await call("bo", "GET", "/v1/organizations")).body).toEqual({ organizations: [], deleted: [] });
    expect((await call("ana", "DELETE", member(org, "local:bo"))).status).toBe(404);
  });

  it("open a member's tasks again when they remove them, or take away the roles that work", async () => {
    const org = await newOrg("ana");
    const tasks = `/v1/organizations/${org}/tasks`;
    await call("ana", "POST", tasks, { tasks: [{ title: "T" }] });
    const ways = [
      { who: "bo", change: () => call("ana", "PUT", `${member(org, "local:bo")}/roles`, { roles: ["manager"] }) },
      { who: "cy", change: () => call("ana", "DELETE", member(org, "local:cy")) },
    ];
    for (const { who, change } of ways) {
      await join("ana", org, who, ["worker"]);
      expect((await call(who, "POST", `/v1/organizations/${org}/work/ask`, {})).body.outcome).toBe("task");
      expect((await change()).status).toBe(200);
      expect((await call("ana", "GET", tasks)).body.tasks).toMatchObject([{ state: "open", view: "ready" }]);
      expect((await call("ana", "GET", `/v1/organizations/${org}/outstanding`)).body.leases).toEqual([]);
    }
  });

  it("rename an organization, which is recorded, and nobody else may", async () => {
    const org = await newOrg("ana");
    const inv = await call("ana", "POST", `/v1/organizations/${org}/invitations`, { roles: ["manager"] });
    await call("bo", "POST", "/v1/invitations/accept", { code: inv.body.code });
    expect((await call("bo", "PATCH", `/v1/organizations/${org}`, { name: "Mine" })).body.error).toMatchObject({ code: "forbidden", reason: "role_lacks_scope" });
    expect((await call("ana", "PATCH", `/v1/organizations/${org}`, { name: " Garden " })).body).toMatchObject({ id: org, name: "Garden", roles: ["owner"] });
    expect((await call("bo", "GET", "/v1/organizations")).body.organizations).toMatchObject([{ id: org, name: "Garden", roles: ["manager"] }]);
    expect((await call("ana", "GET", `/v1/organizations/${org}/member-changes?limit=1`)).body.changes).toMatchObject([{ type: "organization.renamed", subject: org, name: "Garden", actor: "local:ana" }]);
  });

  it("limit a member to some queues: what they ask for and report, not what they see", async () => {
    const org = await newOrg("ana");
    const base = `/v1/organizations/${org}`;
    const inv = await call("ana", "POST", `${base}/invitations`, { roles: ["worker"], queues: ["docs", "build", "docs"] });
    expect(inv.body.queues).toEqual(["build", "docs"]);
    expect((await call("ana", "GET", `${base}/invitations`)).body.invitations).toMatchObject([{ queues: ["build", "docs"] }]);
    expect((await call("bo", "POST", "/v1/invitations/accept", { code: inv.body.code })).body.queues).toEqual(["build", "docs"]);
    expect((await call("bo", "GET", "/v1/organizations")).body.organizations).toMatchObject([{ id: org, queues: ["build", "docs"] }]);

    // Reports: every task in the call must be in one of them, the default queue included.
    const refused = await call("bo", "POST", `${base}/tasks`, { tasks: [{ title: "Fine", queue: "docs" }, { title: "Not named" }] });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ code: "forbidden_queue", queue: "default", queues: ["build", "docs"] });
    expect((await call("bo", "POST", `${base}/tasks?dry_run=1`, { tasks: [{ title: "Ops", queue: "ops" }] })).body.error.code).toBe("forbidden_queue");
    await call("ana", "POST", `${base}/tasks`, { tasks: [{ title: "Ops", queue: "ops", importance: 5 }, { title: "Docs", queue: "docs" }] });
    expect((await call("bo", "GET", `${base}/tasks`)).body.tasks.map((t: { title: string }) => t.title)).toEqual(["Docs", "Ops"]);

    // Notes: on a task they may work on, though they see the notes on every task.
    const [docs, ops] = (await call("bo", "GET", `${base}/tasks`)).body.tasks.map((t: { id: string }) => t.id);
    expect((await call("bo", "POST", `${base}/tasks/${docs}/notes`, { text: "Mine to do" })).status).toBe(200);
    expect((await call("bo", "POST", `${base}/tasks/${ops}/notes`, { text: "Not mine" })).body.error).toMatchObject({ code: "forbidden_queue", queue: "ops" });
    expect((await call("bo", "GET", `${base}/tasks/${ops}/notes`)).body.notes).toEqual([]);

    // Asks: another queue is refused by name, and never given when none is named.
    expect((await call("bo", "POST", `${base}/work/ask`, { queues: ["docs", "ops"] })).body.error).toMatchObject({ code: "forbidden_queue", queue: "ops" });
    const held = await call("bo", "POST", `${base}/work/ask`, {});
    expect(held.body).toMatchObject({ outcome: "task", task: { title: "Docs" } });

    // A task's parts may go in its own queue or the member's, and nowhere else.
    const report = (parts: object[]) => call("bo", "POST", `${base}/leases/${held.body.lease.id}/report`, { fence: 1, outcome: "decomposed", parts, keep_first: true });
    expect((await report([{ title: "Part", queue: "ops" }])).body.error.code).toBe("forbidden_queue");
    const parts = await report([{ title: "Write" }, { title: "Build", queue: "build" }]);
    expect(parts.body).toMatchObject({ outcome: "decomposed", lease: { fence: 1 } });

    // Moved to another queue, they lose what they hold outside it; with the limit lifted, all is open to them.
    const limit = (queues?: string[]) => call("ana", "PUT", `${member(org, "local:bo")}/queues`, queues ? { queues } : {});
    expect((await limit(["docs", "ops"])).body).toMatchObject({ principal: "local:bo", queues: ["docs", "ops"], roles: ["worker"] });
    expect((await call("bo", "GET", `${base}/leases`)).body.leases).toMatchObject([{ task: { title: "Write" } }]);
    expect((await limit(["build"])).body.queues).toEqual(["build"]);
    expect((await call("bo", "GET", `${base}/leases`)).body.leases).toEqual([]);
    expect((await call("bo", "POST", `${base}/work/ask`, {})).body).toMatchObject({ outcome: "task", task: { title: "Build" } });
    expect((await limit()).body.queues).toBeNull();
    expect((await call("bo", "POST", `${base}/work/ask`, { queues: ["ops"], status: { max_tasks: 2 } })).body).toMatchObject({ outcome: "task", task: { title: "Ops" } });
    expect((await call("ana", "PUT", `${member(org, "local:nobody")}/queues`, {})).body.error).toMatchObject({ code: "not_found", reason: "no_such_member" });
  });

  it("limit what a member may offer: what they are given, not what they report", async () => {
    const org = await newOrg("ana");
    const base = `/v1/organizations/${org}`;
    const inv = await call("ana", "POST", `${base}/invitations`, { roles: ["worker"], capabilities: ["TS", "docs", "ts"] });
    expect(inv.body.capabilities).toEqual(["docs", "ts"]);
    expect((await call("ana", "GET", `${base}/invitations`)).body.invitations).toMatchObject([{ capabilities: ["docs", "ts"] }]);
    expect((await call("bo", "POST", "/v1/invitations/accept", { code: inv.body.code })).body.capabilities).toEqual(["docs", "ts"]);
    expect((await call("bo", "GET", "/v1/organizations")).body.organizations).toMatchObject([{ id: org, capabilities: ["docs", "ts"] }]);

    const tasks = [{ title: "Train", needs: ["gpu"], importance: 5 }, { title: "Code", needs: ["ts"] }];
    expect((await call("bo", "POST", `${base}/tasks`, { tasks })).status).toBe(200);
    const ask = (capabilities: string[], more = {}) => call("bo", "POST", `${base}/work/ask`, { status: { capabilities, max_tasks: 9 }, ...more });
    const refused = await ask(["Ts", "GPU"]);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ code: "forbidden", reason: "capability_not_granted", not_granted: ["gpu"], capabilities: ["docs", "ts"] });
    const held = await ask(["Ts"]);
    expect(held.body).toMatchObject({ outcome: "task", task: { title: "Code" } });

    // Splitting a task gives its first part without an ask: not when it needs what they were not granted.
    const parts = [{ title: "Train more", needs: ["gpu"] }];
    expect((await call("bo", "POST", `${base}/leases/${held.body.lease.id}/report`, { fence: 1, outcome: "decomposed", parts, keep_first: true })).body).toMatchObject({ outcome: "decomposed", lease: null });

    // Granted other things, they lose what they hold that needs what they may no longer offer.
    const grant = (capabilities?: string[]) => call("ana", "PUT", `${member(org, "local:bo")}/capabilities`, capabilities ? { capabilities } : {});
    expect((await grant()).body).toMatchObject({ principal: "local:bo", capabilities: null });
    expect((await ask(["gpu"])).body).toMatchObject({ outcome: "task", task: { title: "Train" } });
    await call("ana", "POST", `${base}/tasks`, { tasks: [{ title: "Sweep" }] });
    expect((await ask([])).body).toMatchObject({ outcome: "task", task: { title: "Sweep" } });
    expect((await grant([])).body.capabilities).toEqual([]);
    expect((await call("bo", "GET", `${base}/leases`)).body.leases).toMatchObject([{ task: { title: "Sweep" } }]);
    expect((await ask(["docs"])).body.error).toMatchObject({ reason: "capability_not_granted", capabilities: [] });
    expect((await call("ana", "PUT", `${member(org, "local:nobody")}/capabilities`, {})).body.error).toMatchObject({ code: "not_found", reason: "no_such_member" });
  });

  it("end a wait for work that offers what is no longer granted", async () => {
    const org = await newOrg("ana");
    const base = `/v1/organizations/${org}`;
    await join("ana", org, "bo", ["worker"]);
    const waiting = call("bo", "POST", `${base}/work/ask`, { status: { capabilities: ["gpu"] }, wait_s: 20 });
    // Wait until the ask is held: a worker is known once it has asked.
    await vi.waitFor(async () => expect((await call("ana", "GET", `${base}/workers`)).body.workers).toHaveLength(1));
    await call("ana", "PUT", `${member(org, "local:bo")}/capabilities`, { capabilities: ["ts"] });
    expect((await waiting).body).toMatchObject({ outcome: "try_again_later" });
    await call("ana", "POST", `${base}/tasks`, { tasks: [{ title: "Train", needs: ["gpu"] }] });
    expect((await call("bo", "GET", `${base}/leases`)).body.leases).toEqual([]);
  });

  it("end a removed member's long poll without giving it the task just taken back", async () => {
    const org = await newOrg("ana");
    await join("ana", org, "bo", ["worker"]);
    await call("ana", "POST", `/v1/organizations/${org}/tasks`, { tasks: [{ title: "T" }] });
    const ask = `/v1/organizations/${org}/work/ask`;
    expect((await call("bo", "POST", ask, {})).body.outcome).toBe("task");
    const started = Date.now();
    const poll = call("bo", "POST", ask, { wait_s: 20, status: { max_tasks: 2 } });
    await new Promise((r) => setTimeout(r, 200));
    expect((await call("ana", "DELETE", member(org, "local:bo"))).status).toBe(200);
    expect((await poll).body).toMatchObject({ outcome: "try_again_later" });
    expect(Date.now() - started).toBeLessThan(5000);
    expect((await call("ana", "GET", `/v1/organizations/${org}/tasks`)).body.tasks).toMatchObject([{ state: "open" }]);
  });

  it("always leave the organization an owner", async () => {
    const org = await newOrg("ana");
    for (const r of [await call("ana", "PUT", `${member(org, "local:ana")}/roles`, { roles: ["worker"] }), await call("ana", "DELETE", member(org, "local:ana"))]) {
      expect(r.status).toBe(409);
      expect(r.body.error).toMatchObject({ code: "conflict", reason: "last_owner" });
    }
    await join("ana", org, "cy", ["owner"]);
    expect((await call("ana", "PUT", `${member(org, "local:ana")}/roles`, { roles: ["worker"] })).body).toMatchObject({ roles: ["worker"] });
    expect((await call("cy", "DELETE", member(org, "local:cy"))).status).toBe(409);
    expect((await call("cy", "DELETE", member(org, "local:ana"))).status).toBe(200);
  });

  it("are the only ones who manage members", async () => {
    const org = await newOrg("ana");
    await join("ana", org, "mia", ["manager"]);
    for (const [method, path, body] of [
      ["GET", `/v1/organizations/${org}/invitations`, undefined],
      ["PUT", `${member(org, "local:ana")}/roles`, { roles: ["worker"] }],
      ["DELETE", member(org, "local:ana"), undefined],
    ] as const) {
      expect((await call("mia", method, path, body)).body.error).toMatchObject({ code: "forbidden", reason: "role_lacks_scope" });
    }
  });
});

describe("a write with an Idempotency-Key", () => {
  const four = <T>(f: () => Promise<T>): Promise<T[]> => Promise.all([f(), f(), f(), f()]);

  it("is made once, though identical requests arrive together, and each gets the one reply", async () => {
    const made = await four(() => call("ana", "POST", "/v1/organizations", { name: "Acme" }, "make"));
    const org = made[0]?.body.id as string;
    expect(made).toEqual(Array(4).fill({ status: 200, body: expect.objectContaining({ id: org }) }));
    expect((await call("ana", "GET", "/v1/organizations")).body.organizations).toHaveLength(1);

    const invitations = `/v1/organizations/${org}/invitations`;
    const invited = await four(() => call("ana", "POST", invitations, { roles: ["worker"] }, "invite"));
    const code = invited[0]?.body.code as string;
    expect(invited).toEqual(Array(4).fill({ status: 200, body: expect.objectContaining({ code }) }));
    expect((await call("ana", "GET", invitations)).body.invitations).toHaveLength(1);

    const joined = await four(() => call("bo", "POST", "/v1/invitations/accept", { code }, "join"));
    expect(joined).toEqual(Array(4).fill({ status: 200, body: expect.objectContaining({ id: org, roles: ["worker"] }) }));
  });

  it("gets its reply again when the first was lost, even where doing it again would be refused", async () => {
    const org = await newOrg("ana");
    await join("ana", org, "bo", ["worker"]);
    const remove = () => call("ana", "DELETE", `/v1/organizations/${org}/members/${encodeURIComponent("local:bo")}`, undefined, "remove");
    expect(await remove()).toEqual({ status: 200, body: { removed: "local:bo" } });
    expect(await remove()).toEqual({ status: 200, body: { removed: "local:bo" } });
  });

  it("keeps no reply when it was refused, though old replies were deleted along with it", async () => {
    const org = await newOrg("ana");
    const old = { key: "k", hash: "h" };
    const ana = { id: "local:ana", kind: "human", displayName: "ana", pays: true } as const;
    await createOrganization(db, keyedWrite(db, ana.id, "create_organization", old, 0), ana, "Old", { by: ana.id, credential: "localdev", now: 0 });
    expect(await replay(db, ana.id, "create_organization", old, 1)).not.toBeNull();
    const demote = () => call("ana", "PUT", `/v1/organizations/${org}/members/${encodeURIComponent("local:ana")}/roles`, { roles: ["worker"] }, "demote");
    expect((await demote()).body.error).toMatchObject({ reason: "last_owner" });
    expect(await replay(db, ana.id, "create_organization", old, 1)).toBeNull();
    await join("ana", org, "cy", ["owner"]);
    expect((await demote()).status).toBe(200);
  });
});

describe("an invitation", () => {
  it("lets no one in once whoever made it may no longer invite", async () => {
    const org = await newOrg("ana");
    await join("ana", org, "mal", ["owner"]);
    const made = async () => (await call("mal", "POST", `/v1/organizations/${org}/invitations`, { roles: ["owner"] })).body.code as string;
    const [kept, forFriend] = [await made(), await made()];
    expect((await call("ana", "PUT", `/v1/organizations/${org}/members/local:mal/roles`, { roles: ["worker"] })).status).toBe(200);
    expect((await call("friend", "POST", "/v1/invitations/accept", { code: forFriend })).body.error).toMatchObject({ code: "not_found", reason: "invitation_unknown" });
    expect((await call("ana", "GET", `/v1/organizations/${org}/invitations`)).body.invitations).toEqual([]);
    expect((await call("ana", "DELETE", `/v1/organizations/${org}/members/local:mal`)).status).toBe(200);
    expect((await call("mal", "POST", "/v1/invitations/accept", { code: kept })).body.error).toMatchObject({ code: "not_found" });
  });
});

describe("the record of changes", () => {
  const changes = async (org: string, query = "") => (await call("ana", "GET", `/v1/organizations/${org}/member-changes${query}`)).body as ReplyOf<"list_member_changes">;
  /** Oldest first, without when and with what. */
  const record = async (org: string) =>
    (await changes(org)).changes.reverse().map(({ seq: _seq, at: _at, credential, actor, type, subject, ...set }) => {
      expect(credential).toBe("localdev");
      return [actor, type, subject, set] as const;
    });

  it("says who did what to whom, once for each change, and never an invitation's code", async () => {
    const org = await newOrg("ana");
    const invitations = `/v1/organizations/${org}/invitations`;
    const { id, code } = (await call("ana", "POST", invitations, { roles: ["worker"], queues: ["docs"] }, "invite")).body;
    await call("ana", "POST", invitations, { roles: ["worker"], queues: ["docs"] }, "invite");
    await call("bo", "POST", "/v1/invitations/accept", { code });
    const unused = (await call("ana", "POST", invitations, { roles: ["manager"] })).body;
    await call("ana", "DELETE", `${invitations}/${unused.id}`);
    const bo = `/v1/organizations/${org}/members/local:bo`;
    await call("ana", "PUT", `${bo}/roles`, { roles: ["worker", "manager"] });
    await call("ana", "PUT", `${bo}/queues`, {});
    await call("ana", "PUT", `${bo}/capabilities`, { capabilities: ["TS", "docs"] });
    await call("ana", "DELETE", bo, undefined, "remove");
    await call("ana", "DELETE", bo, undefined, "remove");

    const kept = await record(org);
    expect(kept).toEqual([
      ["local:ana", "organization.created", "local:ana", { name: "Acme" }],
      ["local:ana", "invitation.made", id, { roles: ["worker"], queues: ["docs"], capabilities: null, expires_at: expect.any(String) }],
      ["local:bo", "member.joined", "local:bo", { invitation: id, roles: ["worker"], queues: ["docs"], capabilities: null }],
      ["local:ana", "invitation.made", unused.id, { roles: ["manager"], queues: null, capabilities: null, expires_at: expect.any(String) }],
      ["local:ana", "invitation.revoked", unused.id, {}],
      ["local:ana", "member.roles_set", "local:bo", { roles: ["manager", "worker"] }],
      ["local:ana", "member.queues_set", "local:bo", { queues: null }],
      ["local:ana", "member.capabilities_set", "local:bo", { capabilities: ["docs", "ts"] }],
      ["local:ana", "member.removed", "local:bo", {}],
    ]);
    for (const secret of [code, unused.code]) expect(JSON.stringify(kept)).not.toContain(secret);
  });

  it("has nothing of a change that was refused", async () => {
    const org = await newOrg("ana");
    const ana = `/v1/organizations/${org}/members/local:ana`;
    expect((await call("ana", "PUT", `${ana}/roles`, { roles: ["worker"] })).status).toBe(409);
    expect((await call("ana", "DELETE", ana)).status).toBe(409);
    expect((await call("ana", "DELETE", `/v1/organizations/${org}/members/local:nobody`)).status).toBe(404);
    expect((await call("bo", "POST", "/v1/invitations/accept", { code: "inv_00000000000000000000000000000000" })).status).toBe(404);
    expect((await record(org)).map(([, type]) => type)).toEqual(["organization.created"]);
  });

  it("is read by owners, a page at a time, newest first, and only their own organization's", async () => {
    const org = await newOrg("ana");
    await newOrg("ana", "Other");
    await join("ana", org, "bo", ["manager"]);
    const first = await changes(org, "?limit=2");
    expect(first.changes.map((c) => c.type)).toEqual(["member.joined", "invitation.made"]);
    const last = await changes(org, `?limit=2&before=${String(first.next)}`);
    expect(last).toMatchObject({ changes: [{ type: "organization.created", name: "Acme" }], next: null });
    expect((await call("bo", "GET", `/v1/organizations/${org}/member-changes`)).body.error).toMatchObject({ reason: "role_lacks_scope" });
  });
});
