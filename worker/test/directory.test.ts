// The directory (worker/src/directory.ts) through the app: organizations, invitations, and the
// tenant boundary every operation naming an organization passes.
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ReplyOf } from "@todospace/spec";
import { accept, invite } from "../src/directory.ts";

const db = (env as unknown as { DB: D1Database }).DB;

async function call(who: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, any> }> {
  const res = await SELF.fetch(`https://todospace.test${path}`, {
    method,
    headers: { authorization: `LocalDev ${who}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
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
    expect(r.body).toEqual({ id: expect.stringMatching(/^org_[0-9A-Z]{26}$/), name: "Acme", roles: ["owner"], created_at: expect.any(String) });
    const second = await newOrg("ana", "Beta");
    expect((await call("ana", "GET", "/v1/organizations")).body.organizations.map((o: { id: string }) => o.id)).toEqual([r.body.id, second]);
    expect((await call("bo", "GET", "/v1/organizations")).body).toEqual({ organizations: [] });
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
    expect(inv.body).toEqual({ code: expect.stringMatching(/^inv_[0-9A-Z]{32}$/), roles: ["manager", "worker"], expires_at: expect.any(String) });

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
    const old = await invite(db, org, "local:ana", ["worker"], now + 1000, now);
    await expect(accept(db, old.code, { id: "local:cy", kind: "human", displayName: "cy" }, now + 1000)).rejects.toMatchObject({ code: "not_found" });
  });
});
