// `todospace hashbin-key`: that an owner's approvals are all it takes to make a key and set it, that none is made which
// can't be set, and that the key is never shown, nor put where other programs can read it.
import { describe, expect, it } from "vitest";
import { MOST } from "@todospace/spec";
import { main } from "../src/cli.ts";

const KEY = ["hbk", "made", "secret"].join("_");
const ORG = "org_garden";
const URL_ = "https://tasks.example.com";
const STORE = { keep_months: 3, set_by: "dba:user_1", set_at: "2027-01-01T00:00:00.000Z", snapshots: true, last_snapshot: null, snapshot_problem: null };
const waits = (code: string) => ({ status: 403, body: { error: code, code, gate_request: { id: "gr_1", retry_after: 0.001 } } });

/** What each service has, and how HashBin answers, one after another. */
function world(like: { store?: object; roles?: string[]; scopes?: string[]; methods?: string[]; enroll?: number; refuses?: boolean; hashbin?: { status: number; body: object }[] } = {}) {
  const w = { store: null as object | null, roles: ["owner"], scopes: ["admin:policies", "tasks:read"], methods: ["devicebasedauth"], enroll: 0, refuses: false, hashbin: [] as { status: number; body: object }[], ...like };
  const seen = { ran: [] as string[][], made: [] as { url: string; proof: string | null; body: any }[], set: [] as any[] };
  const run = async (args: string[] = [], env: Record<string, string> = {}) => {
    const [out, err]: [string[], string[]] = [[], []];
    const code = await main(["hashbin-key", ...args], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      env: { TODOSPACE_URL: URL_, TODOSPACE_DBA: "owner", TODOSPACE_ORG: ORG, DBA_ENROLLMENT_TOKEN: "dbae_1", ...env },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const { origin, pathname } = new URL(request.url);
        if (request.method === "HEAD") return new Response(null);
        if (origin !== URL_) {
          seen.made.push({ url: request.url, proof: request.headers.get("dpop"), body: await request.json() });
          const { status, body } = w.hashbin.shift() ?? { status: 201, body: { api_key: KEY, key_id: "key-1" } };
          return Response.json(body, { status });
        }
        if (pathname === "/v1/sign-in") return Response.json({ methods: w.methods, issuer: "https://devicebasedauth.org", audience: "tasks.example.com", namespace: "todospace" });
        if (pathname === "/v1/me") return Response.json({ id: "dba:user_1/dk_1", member: "dba:user_1", kind: "human", display_name: "Ana", scopes: w.scopes, limits: [], online_scopes: [], credential_id: "crd_1" });
        if (pathname === "/v1/organizations") return Response.json({ organizations: [{ id: ORG, name: "Garden", visibility: "private", roles: w.roles, queues: null, capabilities: null, created_at: STORE.set_at }], deleted: [] });
        if (request.method === "GET") return Response.json({ store: w.store });
        if (w.refuses) return Response.json({ error: { code: "conflict", message: "HashBin refused: Unauthorized" } }, { status: 409 });
        seen.set.push(await request.json());
        return Response.json({ store: STORE });
      },
      run: async (command, passed) => {
        seen.ran.push([...command]);
        expect(Object.keys(passed)).not.toContain("DBA_ENROLLMENT_TOKEN");
        if (command.includes("headers")) return { code: 0, stdout: `Authorization: DBA ${command[2] ?? ""}\nDPoP: proof-${String(seen.ran.length)}\n` };
        return { code: command.includes("whoami") ? 1 : command.includes("enroll") ? w.enroll : 0, stdout: "" };
      },
    });
    const text = [...out, ...err].join("\n");
    expect(text).not.toContain(KEY);
    expect(seen.ran.flat().join(" ")).not.toContain(KEY);
    return { code, text, did: seen.ran.filter((c) => c[2] === "hashbin-key").map((c) => c[3]) };
  };
  return { run, seen };
}

describe("todospace hashbin-key", () => {
  it("makes a key that may only publish once its owner approves, sets it, and signs out", async () => {
    const { run, seen } = world({ hashbin: [waits("step_up_required"), waits("gate_pending")] });
    const r = await run();
    expect(r).toMatchObject({ code: 0, did: ["whoami", "enroll", "headers", "headers", "headers", "revoke"] });
    expect(r.text.match(/waiting for an approval/g)).toHaveLength(1);
    const enroll = seen.ran.find((c) => c.includes("enroll")) ?? [];
    expect(enroll).toEqual(expect.arrayContaining(["--force", "hashbin.org", "3600", JSON.stringify({ actions: ["hashbin:account"], require: { step_up: true } })]));
    // Each is asked with a proof of its own.
    expect(new Set(seen.made.map((m) => m.proof)).size).toBe(3);
    expect(seen.made[2]).toMatchObject({ url: "https://hashbin.org/api/auth/apikeys", body: { scopes: ["content:write"], caveats: { monthly_spend_limit_cents: 100, max_upload_bytes: MOST.file_bytes } } });
    const days = (Date.parse(seen.made[2]?.body.expires_at) - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(364);
    expect(seen.set).toEqual([{ key: KEY }]);
  });

  it("replaces a key only when told, and keeps things for as long as before", async () => {
    const { run, seen } = world({ store: STORE });
    expect(await run()).toMatchObject({ code: 1, text: expect.stringContaining("--replace"), did: [] });
    const r = await run(["--replace", "--spend", "5", "--hashbin-url", "https://bin.example.com/"]);
    expect(r).toMatchObject({ code: 0, text: expect.stringContaining("The key it had still works: revoke it at https://bin.example.com/api-keys") });
    expect(seen.made).toMatchObject([{ url: "https://bin.example.com/api/auth/apikeys", body: { caveats: { monthly_spend_limit_cents: 500 } } }]);
    expect(seen.set).toEqual([{ key: KEY, keep_months: 3 }]);
  });

  it.each([
    ["no owner", { roles: ["worker"] }, "is no owner of"],
    ["a credential that can't set it", { scopes: ["tasks:read"] }, "is not for admin:policies"],
    ["local mode", { methods: ["localdev"] }, "is in local mode"],
  ])("makes none for %s, before anything is asked", async (_who, like, why) => {
    const { run, seen } = world(like);
    expect(await run()).toMatchObject({ code: 1, text: expect.stringContaining(why), did: [] });
    expect(seen.made).toEqual([]);
  });

  it("says why there is no key, and signs out all the same", async () => {
    expect(await world({ enroll: 1 }).run()).toMatchObject({ code: 1, text: expect.stringContaining("not approved, so no key was made"), did: ["whoami", "enroll"] });
    const signsOut = { code: 1, did: ["whoami", "enroll", "headers", "revoke"] };
    expect(await world({ hashbin: [{ status: 403, body: { error: "online_required" } }] }).run()).toMatchObject({ ...signsOut, text: expect.stringContaining("Make the API key on its website instead") });
    expect(await world({ hashbin: [{ status: 403, body: { error: "dba_denied", code: "step_up_denied", message: "The owner said no" } }] }).run()).toMatchObject({ ...signsOut, text: expect.stringContaining("made no key (HTTP 403): step_up_denied: The owner said no") });
    const slow = { status: 403, body: { code: "step_up_required", gate_request: { retry_after: 60 } } };
    expect(await world({ hashbin: [slow] }).run(["--wait-s", "5"])).toMatchObject({ ...signsOut, text: expect.stringContaining("nobody approved it in time") });
    expect(await world({ refuses: true }).run()).toMatchObject({ ...signsOut, text: expect.stringContaining("so revoke key-1 at https://hashbin.org/api-keys") });
  });

  it("refuses flags it can't use", async () => {
    for (const args of [["--spend", "0.5"], ["--keep-months", "0"], ["--keep-months", "121"], ["--hashbin-url", "bin"], ["--key", "x"], ["more"]]) expect(await world().run(args)).toMatchObject({ code: 2, did: [] });
    expect(await world().run([], { TODOSPACE_ORG: "" })).toMatchObject({ code: 2, text: expect.stringContaining("Name the organization") });
  });
});
