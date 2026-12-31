// `todospace sign-in`: what it asks the dba CLI for, when it leaves a credential alone, and what it says when it can't go on.
import { describe, expect, it } from "vitest";
import { main } from "../src/cli.ts";

const URL_ = "https://tasks.example.com";
const NOW_S = Math.floor(Date.now() / 1000);
const WORKS = ["work:ask", "work:report", "tasks:report", "tasks:read"];
const LINK = "https://devicebasedauth.org/approve.html#enr_1\n";
const MISSING = Object.assign(new Error("spawn dba ENOENT"), { code: "ENOENT" });

interface Machine {
  /** Which commands there are; npm adds dba. */
  installed: boolean;
  npm: number;
  credential: { aud: string[]; exp: number } | null;
  pending: boolean;
  /** How asking ends: the exit code of dba. */
  approval: number;
  /** The instance refuses the credential the machine began with. */
  revoked: boolean;
  signIn: { methods: string[]; issuer: string; audience: string; namespace: string };
  blocked: string[];
  scopes: readonly string[];
  organizations: { id: string; name: string }[];
}

/** Run it on a machine that is like this, with stand-ins for dba, npm, the issuer and the instance. */
async function signIn(args: string[] = [], like: Partial<Machine> = {}, env: Record<string, string> = {}) {
  const m: Machine = {
    installed: true, npm: 0, credential: null, pending: false, approval: 0, revoked: false, blocked: [], scopes: WORKS, organizations: [{ id: "org_1", name: "One" }],
    signIn: { methods: ["devicebasedauth"], issuer: "https://devicebasedauth.org", audience: "tasks.example.com", namespace: "todospace" },
    ...like,
  };
  const [out, err, ran]: [string[], string[], string[][]] = [[], [], []];
  const enroll = (command: readonly string[]) => {
    if (command.includes("--resume") && !m.pending) return { code: 1, stdout: "" };
    if (m.approval === 0) [m.credential, m.revoked] = [{ aud: ["tasks.example.com"], exp: NOW_S + 3600 }, false];
    return { code: m.approval, stdout: LINK };
  };
  const code = await main(["sign-in", ...args], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: { TODOSPACE_URL: URL_, ...env },
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (m.blocked.includes(url.host)) throw new TypeError("fetch failed", { cause: new Error("Proxy response (403) !== 200 when HTTP Tunneling") });
      if (url.host !== "tasks.example.com") return new Response(null);
      if (url.pathname === "/v1/sign-in") return Response.json(m.signIn);
      if (m.revoked) return Response.json({ error: { code: "credential_revoked", message: "it was revoked" } }, { status: 401 });
      return Response.json(url.pathname === "/v1/me" ? { display_name: "laptop", scopes: m.scopes } : { organizations: m.organizations, deleted: [] });
    },
    run: async (command) => {
      if (command[0] === "npm") {
        ran.push([...command]);
        m.installed = m.npm === 0;
        return { code: m.npm, stdout: "" };
      }
      if (!m.installed) throw MISSING;
      if (command.includes("headers")) return { code: 0, stdout: "Authorization: DBA abc\nDPoP: proof\n" };
      if (command.includes("whoami")) return m.credential ? { code: 0, stdout: JSON.stringify({ credential: m.credential }) } : { code: 1, stdout: "" };
      ran.push([...command]);
      return enroll(command);
    },
  });
  return { code, out: out.join("\n"), err: err.join("\n"), ran };
}

const enrolled = (r: { ran: string[][] }) => r.ran.filter((c) => c.includes("enroll") && !c.includes("--resume"));
const VALID = { aud: ["tasks.example.com"], exp: NOW_S + 3600 };

describe("todospace sign-in", () => {
  it("asks for what a worker does, at the site the instance names, and says how to go on", async () => {
    const r = await signIn(["--name", "laptop", "--wait-s", "60"]);
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(enrolled(r)).toEqual([["dba", "--profile", "todospace", "enroll", "--aud", "tasks.example.com", ...WORKS.flatMap((s) => ["--action", `todospace:${s}`]), "--name", "laptop", "--wait", "60"]]);
    expect(r.out).toContain(`export TODOSPACE_URL=${URL_} TODOSPACE_DBA=todospace TODOSPACE_ORG=org_1`);
  });

  it("installs the dba CLI when there is none", async () => {
    const r = await signIn([], { installed: false });
    expect(r.code).toBe(0);
    expect(r.ran[0]).toEqual(["npm", "install", "--global", "@devicebasedauth/cli"]);
    expect(await signIn([], { installed: false, npm: 243 })).toMatchObject({ code: 1, err: expect.stringContaining("ended with 243") });
  });

  it("asks the issuer that the instance names, and keeps to the profile it is given", async () => {
    const r = await signIn(["--dba", "work"], { signIn: { methods: ["devicebasedauth"], issuer: "https://dba.example.com", audience: "tasks.example.com", namespace: "todospace" } });
    expect(enrolled(r)[0]?.slice(0, 6)).toEqual(["dba", "--profile", "work", "--origin", "https://dba.example.com", "enroll"]);
    expect(r.out).toContain("TODOSPACE_DBA=work");
  });

  it("asks for actions in the instance's own namespace", async () => {
    const r = await signIn([], { signIn: { methods: ["devicebasedauth"], issuer: "https://devicebasedauth.org", audience: "tasks.example.com", namespace: "mytasks" } });
    expect(enrolled(r)[0]?.filter((a) => a.includes(":"))).toEqual(WORKS.map((s) => `mytasks:${s}`));
  });

  it("leaves a credential that works alone, even when told to ask again", async () => {
    for (const args of [[], ["--again"]]) expect(await signIn(args, { credential: VALID })).toMatchObject({ code: 0, ran: [], out: expect.stringContaining("Signed in") });
  });

  it("replaces one that ran out, and one that was refused only when told to", async () => {
    expect(enrolled(await signIn([], { credential: { ...VALID, exp: NOW_S - 1 } }))[0]).toContain("--force");
    expect(await signIn([], { credential: VALID, revoked: true })).toMatchObject({ code: 1, ran: [], err: expect.stringContaining("--again") });
    const again = await signIn(["--again"], { credential: VALID, revoked: true });
    expect(again.code).toBe(0);
    expect(enrolled(again)[0]).toContain("--force");
  });

  it("never replaces one for another site, or for less than a worker does", async () => {
    expect(await signIn(["--again"], { credential: { aud: ["other.example.com"], exp: NOW_S + 3600 } })).toMatchObject({ code: 1, ran: [], err: expect.stringContaining("signed in to other.example.com") });
    expect(await signIn(["--again"], { credential: VALID, scopes: ["tasks:read"] })).toMatchObject({ code: 1, ran: [], err: expect.stringContaining("todospace:work:ask") });
  });

  it("goes on waiting for the link of a run that was cut short, and makes a new one only when told to", async () => {
    const r = await signIn(["--wait-s", "9"], { pending: true });
    expect(r.code).toBe(0);
    expect(r.ran).toEqual([["dba", "--profile", "todospace", "enroll", "--resume", "--wait", "9"]]);
    const denied = await signIn([], { pending: true, approval: 1 });
    expect(denied).toMatchObject({ code: 1, err: expect.stringContaining("--again") });
    expect(enrolled(denied)).toEqual([]);
    expect(enrolled(await signIn(["--again"], { pending: true }))[0]).toContain("--force");
  });

  it("uses an enrollment token at once, whatever link was waited for", async () => {
    const r = await signIn([], { pending: true }, { DBA_ENROLLMENT_TOKEN: "dbae_1" });
    expect(r.ran).toHaveLength(1);
    expect(r.ran[0]).toContain("--force");
    expect(`${r.out}${r.err}${r.ran.flat().join(" ")}`).not.toContain("dbae_1");
  });

  it("names every host that a cloud session has to allow, at once and before it asks for anything", async () => {
    const both = await signIn([], { blocked: ["tasks.example.com", "devicebasedauth.org"] });
    expect(both).toMatchObject({ code: 1, ran: [] });
    expect(both.err).toContain("allow tasks.example.com and devicebasedauth.org in the network settings");
    expect(both.err).toContain("Proxy response (403)");
    expect((await signIn([], { blocked: ["devicebasedauth.org"] })).err).toContain("allow devicebasedauth.org in the network settings");
  }, 10_000);

  it("says which organizations there are when there is not just one", async () => {
    expect((await signIn([], { organizations: [] })).out).toContain("ask an owner");
    const two = await signIn([], { organizations: [{ id: "org_1", name: "One" }, { id: "org_2", name: "Two" }] });
    expect(two.out).toContain("org_1 (One), org_2 (Two)");
    expect(two.out).not.toContain("TODOSPACE_ORG=");
  });

  it("refuses what it can't sign in to", async () => {
    expect((await signIn([], { signIn: { methods: ["devicebasedauth", "localdev"], issuer: "http://localhost:8787", audience: "tasks.example.com", namespace: "todospace" } })).err).toContain("local mode");
    expect((await signIn([], { signIn: { methods: ["devicebasedauth"], issuer: "https://devicebasedauth.org", audience: "bank.example.com", namespace: "todospace" } })).err).toContain("takes credentials for bank.example.com");
    for (const args of [["--profile", "x"], ["now"], ["--wait-s", "soon"], ["--dba", "a;b"], ["--url", "tasks"]]) expect(await signIn(args)).toMatchObject({ code: 2, ran: [] });
  });
});
