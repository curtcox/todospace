// Signing in from a browser (PLAN §7), through local mode's stand-in for devicebasedauth.org.
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SESSION_HEADER } from "@todospace/spec";
import type { Env } from "../src/env.ts";
import { pageHere } from "../src/auth/routes.ts";
import { endSessionsOf, startSession } from "../src/auth/sessions.ts";
import { BASE } from "./dba-device.ts";

const testEnv = env as unknown as Env;
const get = (url: string, cookie = "") => SELF.fetch(url, { redirect: "manual", headers: { cookie } });
/** The cookies an answer sets, as the browser sends them back. */
const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]!).filter((c) => !c.endsWith("=")).join("; ");
const me = (cookie: string, headers: Record<string, string> = { [SESSION_HEADER.name]: SESSION_HEADER.value }) => SELF.fetch(`${BASE}/v1/me`, { headers: { cookie, ...headers } });

/** Start signing in, and approve as this account: where the issuer sends the browser, and its cookies. */
async function approved(account = "ana", back = "/work?x=1") {
  const start = await get(`${BASE}/auth/signin?return=${encodeURIComponent(back)}`);
  expect(start.status).toBe(303);
  const ask = new URL(start.headers.get("location")!);
  expect(await (await get(ask.href)).text()).toContain("Pretend devicebasedauth.org");
  ask.searchParams.set("account", account);
  return { callback: (await get(ask.href)).headers.get("location")!, cookie: cookiesOf(start), start };
}

describe("signing in from a browser", () => {
  it("ends at the page asked for, with a session of the account's", async () => {
    const { callback, cookie, start } = await approved();
    expect(start.headers.get("set-cookie")).toMatch(/^__Host-.*; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/);
    const done = await get(callback, cookie);
    expect(done.headers.get("location")).toBe("/work?x=1");
    const session = cookiesOf(done);
    expect(session).toMatch(/^__Host-todospace_session=\w{32}$/);
    expect(await (await me(session)).json()).toMatchObject({ id: "dba:acct_ana", member: "dba:acct_ana", kind: "human", display_name: "ana" });

    const out = await SELF.fetch(`${BASE}/auth/signout`, { method: "POST", redirect: "manual", headers: { cookie: session } });
    expect(out.status).toBe(303);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await (await me(session)).json()).toMatchObject({ error: { code: "unauthenticated", reason: "session_ended" } });
  });

  it("does not take the session's cookie as a caller's word without the header only our pages send", async () => {
    const { callback, cookie } = await approved();
    expect(await (await me(cookiesOf(await get(callback, cookie)), {})).json()).toMatchObject({ error: { reason: "no_credential" } });
  });

  it("finishes only in the browser that started it, and only once", async () => {
    const mine = await approved("mallory");
    const theirs = await approved("ana");
    const location = async (url: string, cookie = "") => {
      const res = await get(url, cookie);
      expect(cookiesOf(res)).toBe("");
      return res.headers.get("location");
    };
    expect(await location(mine.callback)).toBe("/?sign_in_problem=stale");
    expect(await location(mine.callback, theirs.cookie)).toBe("/?sign_in_problem=declined");
    expect(await location(`${BASE}/auth/callback?error=access_denied`, mine.cookie)).toBe("/?sign_in_problem=declined");
  });

  it("returns only to this site", () => {
    expect(pageHere(testEnv, "/members?a=b")).toBe("/members?a=b");
    for (const bad of [undefined, "https://evil.example/", "//evil.example", "/\\evil.example", "javascript:alert(1)", "http://["]) expect(pageHere(testEnv, bad)).toBe("/");
    expect(pageHere(testEnv, "/.//evil.example")).toBe("/evil.example");
  });

  it("ends when the credential it was signed in with is revoked", async () => {
    const cookie = (await startSession(testEnv, { account: "acct_ana", name: "", credentialId: "crd_1" }, Date.now())).split(";")[0]!;
    expect(((await (await me(cookie)).json()) as { display_name: string }).display_name).toBe("acct_ana");
    for (const _again of [1, 2]) expect(await endSessionsOf(testEnv, "crd_1", Date.now())).toEqual(["dba:acct_ana"]);
    expect((await me(cookie)).status).toBe(401);
  });

  it("says how to sign in", async () => {
    expect(await (await SELF.fetch(`${BASE}/v1/sign-in`)).json()).toEqual({ methods: ["devicebasedauth", "localdev"], issuer: `${BASE}/dev/dba`, audience: "todospace.test", namespace: "todospace", problem_reports: null });
  });
});
