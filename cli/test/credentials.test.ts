// How the CLI says who is calling: the dba CLI's signature, a token, or local mode's name.
import { describe, expect, it } from "vitest";
import { main } from "../src/cli.ts";

const URL_ = "https://todospace.test";

/** Call whoami with this environment and flags; the dba CLI is a stand-in answering this. */
async function callAs(env: Record<string, string>, args: string[] = [], dba = { code: 0, stdout: "Authorization: DBA abc\nDPoP: proof\n" }) {
  const sent: Record<string, string>[] = [];
  const ran: { command: readonly string[]; env: Record<string, string>; quiet: boolean | undefined }[] = [];
  const err: string[] = [];
  const code = await main(["whoami", ...args], {
    out: () => undefined,
    err: (l) => err.push(l),
    env: { TODOSPACE_URL: URL_, ...env },
    fetch: async (_, init) => {
      sent.push(Object.fromEntries(new Headers(init?.headers)));
      return Response.json({});
    },
    run: async (command, given, _stdin, _signal, opts) => {
      ran.push({ command, env: given, quiet: opts?.quiet });
      return dba;
    },
  });
  return { code, sent, ran, err: err.join("\n") };
}

describe("who the CLI calls as", () => {
  it("is a device, each call signed by the dba CLI", async () => {
    const r = await callAs({ TODOSPACE_DBA: "work", DBA_HOME: "/keys" });
    expect(r.ran).toEqual([{ command: ["dba", "--profile", "work", "headers", "GET", `${URL_}/v1/me`], env: { TODOSPACE_URL: URL_, TODOSPACE_DBA: "work", DBA_HOME: "/keys", NODE_USE_ENV_PROXY: "1", NODE_NO_WARNINGS: "1" }, quiet: true }]);
    expect(r.sent).toMatchObject([{ authorization: "DBA abc", dpop: "proof" }]);
  });

  it("is a bearer token from the environment, never shown", async () => {
    const r = await callAs({ TODOSPACE_TOKEN: "secret", TODOSPACE_AS: "ana" });
    expect(r.sent).toMatchObject([{ authorization: "Bearer secret" }]);
  });

  it("is what a flag says, before the environment", async () => {
    const env = { TODOSPACE_DBA: "work", TODOSPACE_TOKEN: "secret", TODOSPACE_AS: "ana" };
    expect((await callAs(env, ["--as", "bo"])).sent).toMatchObject([{ authorization: "localdev bo" }]);
    expect((await callAs(env, ["--dba", "home"])).ran[0]!.command).toContain("home");
    expect(await callAs(env, ["--dba"])).toMatchObject({ code: 2, err: "--dba needs a value" });
  });

  it("says what to look at when the dba CLI does not sign", async () => {
    const r = await callAs({ TODOSPACE_DBA: "work" }, [], { code: 1, stdout: "" });
    expect(r).toMatchObject({ code: 1, sent: [] });
    expect(r.err).toContain("is the profile work enrolled for todospace.test?");
  });
});

describe("a call that needs someone's approval", () => {
  it("says where, waits, and signs each try anew", async () => {
    const [out, err, proofs]: [string[], string[], (string | null)[]] = [[], [], []];
    let signed = 0;
    const code = await main(["pause-organization", "--organization", "org_1", "--json"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      env: { TODOSPACE_URL: URL_, TODOSPACE_DBA: "work" },
      fetch: async (_, init) => {
        const n = proofs.push(new Headers(init?.headers).get("dpop"));
        return n < 3 ? Response.json({ error: { code: "step_up_required", message: "wait", reason: "approval_pending", retry_after_s: 0, approve_url: "https://dba.test/a" } }, { status: 403 }) : Response.json({ paused: null });
      },
      run: async () => ({ code: 0, stdout: `Authorization: DBA abc\nDPoP: ${String(++signed)}\n` }),
    });
    expect({ code, out, err, proofs }).toEqual({ code: 0, out: ['{"paused":null}'], err: ["waiting for an approval: https://dba.test/a"], proofs: ["1", "2", "3"] });
  });
});

describe("who `todospace work` calls as", () => {
  it("is the dba profile a flag names, for every call", async () => {
    const ran: (readonly string[])[] = [];
    const sent: (string | null)[] = [];
    const code = await main(["work", "--dba", "ci", "--organization", "org_1", "--once", "--", "true"], {
      out: () => undefined,
      err: () => undefined,
      env: { TODOSPACE_URL: URL_, TODOSPACE_AS: "ana" },
      fetch: async (_, init) => {
        sent.push(new Headers(init?.headers).get("authorization"));
        return Response.json({ outcome: "try_again_later", retry_after_s: 1, reason: "no_ready_work" });
      },
      run: async (command) => {
        ran.push(command);
        return { code: 0, stdout: "Authorization: DBA abc\n" };
      },
    });
    expect({ code, sent }).toEqual({ code: 0, sent: ["DBA abc"] });
    expect(ran.map((c) => c.slice(0, 3))).toEqual([["dba", "--profile", "ci"]]);
  });
});
