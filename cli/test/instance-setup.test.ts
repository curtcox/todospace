// `todospace instance setup`: what it does at each service, that it does only what is missing, and that no secret is shown.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main } from "../src/cli.ts";
import { REPO_ROOT } from "../src/instance.ts";

const OWNER = "user_1";
const NOW_S = Math.floor(Date.now() / 1000);
const CREDENTIAL = { acct: OWNER, aud: ["devicebasedauth.org", "tally.devicebasedauth.org"], exp: NOW_S + 3600 };
const ALL = ["DBA_API_KEY", "TALLY_KEY", "SEALING_KEY"];
const KEY = "tly_todospace_secret";

/** What is there already, at each service and on this machine. */
interface World {
  credential: Record<string, unknown> | null;
  accepted: boolean;
  approval: number;
  registering: number;
  secrets: string[];
  /** Wrangler lists no secrets, or takes none. */
  wrangler: "works" | "lists nothing" | "sets nothing";
  services: string[];
  held: number;
  audience: string;
  /** What the instance goes by, as it says, and at tally. */
  namespace: string;
}

const rendered: string[] = [];
afterAll(() => {
  for (const dir of rendered) rmSync(dir, { recursive: true, force: true });
});

function world(like: Partial<World> = {}) {
  const w: World = { credential: null, accepted: true, approval: 0, registering: 0, secrets: [], wrangler: "works", services: [], held: 0, audience: "tasks.example.com", namespace: "todospace", ...like };
  // An environment of its own, since each is rendered to a folder in build/.
  const env = `test-setup-${String(process.pid)}-${String(rendered.length)}`;
  const out = join(REPO_ROOT, "build/instances", env);
  rendered.push(out);
  const file = join(mkdtempSync(join(tmpdir(), "todospace-setup-test-")), "instance.json");
  const example = JSON.parse(readFileSync(join(REPO_ROOT, "examples/instance.example.json"), "utf8")) as { environments: { production: object } };
  const write = (more: object = {}) => {
    writeFileSync(file, JSON.stringify({ environments: { [env]: { ...example.environments.production, owner: OWNER, vars: {}, namespace: undefined, ...more } } }));
  };
  write();
  const tally = (command: readonly string[]): unknown => {
    const url = command.find((a) => a.startsWith("https://")) ?? "";
    const body = command.includes("-d") ? (JSON.parse(command[command.indexOf("-d") + 1] ?? "") as Record<string, unknown>) : null;
    if (url.includes("/v1/statement")) return { holds: [{ service: "other", held_microdollars: 9 }, ...(w.held > 0 ? [{ service: w.namespace, held_microdollars: w.held }] : [])] };
    if (url.endsWith(`/v1/allowances/${w.namespace}`)) {
      if (!w.services.includes(w.namespace)) return { error: "No such service", code: "unknown_service" };
      w.held += Number(body?.amount_microdollars);
      return { txn_id: "t" };
    }
    if (!command.some((a) => a.startsWith("@") && readFileSync(a.slice(1), "utf8") === "X-Operator-Key: operator-secret\n")) return { error: "Not the operator", code: "forbidden" };
    if (!body) return { services: w.services.map((id) => ({ id })) };
    w.services.push(String(body.id));
    return { service: body, service_key: KEY };
  };
  const setup = async (args: string[] = [], vars: Record<string, string> = {}) => {
    const [shown, ran, given]: [string[], string[][], Record<string, string>] = [[], [], {}];
    const code = await main(["instance", "setup", file, "--env", env, ...args], {
      out: (l) => shown.push(l),
      err: (l) => shown.push(l),
      env: vars,
      fetch: async (input) => {
        const { host, pathname } = new URL(input instanceof Request ? input.url : input);
        if (pathname === "/v1/sign-in") return Response.json({ methods: ["devicebasedauth"], issuer: "https://devicebasedauth.org", audience: w.audience, namespace: w.namespace });
        return host === "ledger.example.net" && pathname === "/v1/config" ? Response.json({ audience: "tally.example.net" }) : new Response(null);
      },
      run: async (command, passed, stdin, _signal, opts) => {
        const answer = (exit: number, stdout = "") => {
          if (!opts?.quiet) shown.push(stdout);
          return { code: exit, stdout };
        };
        if (command[0] === "pnpm") {
          if (command.includes("list")) return w.wrangler === "lists nothing" ? answer(1) : answer(0, JSON.stringify(w.secrets.map((name) => ({ name, type: "secret_text" }))));
          ran.push([...command]);
          if (w.wrangler === "sets nothing") return answer(1);
          const name = command[command.indexOf("put") + 1] ?? "";
          given[name] = stdin;
          w.secrets.push(name);
          return answer(0);
        }
        if (command.includes("whoami")) return command.includes("--online") ? answer(w.accepted ? 0 : 1) : w.credential ? answer(0, JSON.stringify({ credential: w.credential })) : answer(1);
        if (command.includes("--resume")) return answer(1);
        ran.push([...command]);
        expect(Object.keys(passed)).not.toContain("DBA_ENROLLMENT_TOKEN");
        if (command.includes("enroll")) {
          if (w.approval === 0) [w.credential, w.accepted] = [CREDENTIAL, true];
          return answer(w.approval);
        }
        if (command.includes("audiences")) return answer(w.registering, "registered");
        if (command.includes("keys")) {
          w.secrets.push(command[command.indexOf("put") + 1] ?? "");
          return answer(0);
        }
        return answer(0, JSON.stringify(tally(command)));
      },
    });
    const text = shown.join("\n");
    // Whatever happens, nothing shows a secret, nor puts one where other programs can read it.
    for (const secret of [KEY, "operator-secret", given.SEALING_KEY || KEY]) {
      expect(text).not.toContain(secret);
      expect(ran.flat().join(" ")).not.toContain(secret);
    }
    return { code, text, given, ran, did: ran.map((c) => (c[0] === "pnpm" ? `put ${c[c.indexOf("put") + 1] ?? ""}` : c.includes("curl") ? `${c.includes("-X") ? "post" : "get"} ${(c.find((a) => a.startsWith("https://")) ?? "").replace(/^.*\/v1\//, "")}` : (c[3] ?? ""))) };
  };
  return { w, setup, write, kept: join(out, "tally-key") };
}
const OPERATES = { TALLY_OPERATOR_KEY: "operator-secret" };
const READS = "get statement?limit=1";

describe("todospace instance setup", () => {
  it("does everything that a new instance lacks, and nothing the second time but look", async () => {
    const { w, setup, kept } = world();
    const first = await setup(["--tally-operator", "operator", "--fund", "5"], { ...OPERATES, DBA_ENROLLMENT_TOKEN: "dbae_1" });
    expect(first).toMatchObject({ code: 0, did: ["put SEALING_KEY", "enroll", "audiences", "keys", "get admin/services", "post admin/services", "put TALLY_KEY", READS, "post allowances/todospace"] });
    expect(first.given.TALLY_KEY).toBe(KEY);
    expect(first.given.SEALING_KEY).toHaveLength(64);
    expect(existsSync(kept)).toBe(false);
    expect(w).toMatchObject({ secrets: ["SEALING_KEY", "DBA_API_KEY", "TALLY_KEY"], held: 5_000_000 });

    const second = await setup(["--tally-operator", "operator", "--fund", "5"], OPERATES);
    expect(second).toMatchObject({ code: 0, did: ["audiences", READS] });
    expect(second.text).toContain("with $5.00 left");
  });

  it("asks the instance's owner, for this site and no more, and gives the key straight to the Worker", async () => {
    const { ran } = await world().setup();
    const [, enroll = [], audiences = [], keys = []] = ran;
    expect(enroll.slice(0, 8)).toEqual(["dba", "--profile", "setup-tasks.example.com", "enroll", "--account", OWNER, "--name", "todospace setup of tasks.example.com"]);
    expect(enroll).toContain("devicebasedauth.org,tally.devicebasedauth.org");
    expect(enroll.filter((a) => a.startsWith("{")).map((g) => (JSON.parse(g) as { resources?: string[] }).resources)).toEqual([["tasks.example.com"], undefined, undefined]);
    expect(audiences.slice(3)).toEqual(["audiences", "setup", "tasks.example.com"]);
    expect(keys.join(" ")).toMatch(/--scopes authorize --aud tasks\.example\.com --wait 900 -- pnpm .*wrangler secret put DBA_API_KEY --config .*wrangler\.jsonc$/);
  });

  it("says what is left when only someone else can do it, and does it when they have", async () => {
    const { w, setup } = world({ credential: CREDENTIAL, secrets: ["DBA_API_KEY", "SEALING_KEY"] });
    expect(await setup(["--fund", "5"])).toMatchObject({ code: 1, did: ["audiences"], text: expect.stringContaining("Left: the Worker has no TALLY_KEY") });
    [w.secrets, w.services] = [ALL, ["todospace"]];
    expect(await setup()).toMatchObject({ code: 1, did: ["audiences", READS], text: expect.stringContaining("--fund 5") });
    expect(await setup(["--fund", "7"])).toMatchObject({ code: 0, text: expect.stringContaining("allowance of $7") });
  });

  it("never registers a service again, and keeps its key until the Worker has it", async () => {
    const taken = world({ credential: CREDENTIAL, services: ["todospace"] });
    expect(await taken.setup(["--tally-operator", "operator"], OPERATES)).toMatchObject({ code: 1, text: expect.stringContaining("registered at tally already") });
    expect(await world({ credential: CREDENTIAL }).setup(["--tally-operator", "operator"])).toMatchObject({ code: 1, text: expect.stringContaining("Set TALLY_OPERATOR_KEY") });

    const { w, setup, kept } = world({ credential: CREDENTIAL, secrets: ["DBA_API_KEY", "SEALING_KEY"], wrangler: "sets nothing" });
    expect(await setup(["--tally-operator", "operator"], OPERATES)).toMatchObject({ code: 1, text: expect.stringContaining("did not set TALLY_KEY") });
    expect(existsSync(kept)).toBe(true);
    w.wrangler = "works";
    const again = await setup(["--fund", "1"]);
    expect(again).toMatchObject({ code: 0, given: { TALLY_KEY: KEY } });
    expect(existsSync(kept)).toBe(false);
  });

  it("makes no keys when it can't tell which the Worker has", async () => {
    expect(await world({ wrangler: "lists nothing" }).setup()).toMatchObject({ code: 1, did: [], text: expect.stringContaining("did not list the Worker's secrets") });
  });

  it("stops where something is refused, and replaces a credential only when told to", async () => {
    expect(await world({ approval: 1 }).setup()).toMatchObject({ code: 1, text: expect.stringContaining("--again") });
    expect(await world({ registering: 3 }).setup()).toMatchObject({ code: 1, did: ["put SEALING_KEY", "enroll", "audiences"], text: expect.stringContaining("do what dba says above") });
    expect(await world({ credential: { ...CREDENTIAL, acct: "user_2" } }).setup()).toMatchObject({ code: 1, text: expect.stringContaining("holds another credential") });
    const { setup } = world({ credential: CREDENTIAL, accepted: false, secrets: ALL, held: 1 });
    expect(await setup()).toMatchObject({ code: 1, did: [] });
    const again = await setup(["--again"]);
    expect(again.code).toBe(0);
    expect(again.ran[0]).toContain("--force");
  });

  it("goes by the instance's own name, at a tally of its own too", async () => {
    const { w, setup, write } = world({ namespace: "mytasks" });
    write({ namespace: "mytasks", vars: { TALLY_ORIGIN: "https://ledger.example.net" } });
    // The public tally's operator has a todospace already: that is another.
    w.services.push("todospace");
    const r = await setup(["--tally-operator", "operator", "--fund", "5"], OPERATES);
    expect(r).toMatchObject({ code: 0, text: expect.stringContaining("mytasks now has an allowance of $5") });
    expect(r.did).toContain("post allowances/mytasks");
    expect(w.services).toEqual(["todospace", "mytasks"]);
    expect(r.ran.find((c) => c.includes("enroll"))).toContain("devicebasedauth.org,tally.example.net");

    const undeployed = world();
    undeployed.write({ namespace: "mytasks" });
    expect(await undeployed.setup()).toMatchObject({ code: 1, did: [], text: expect.stringContaining("goes by the namespace todospace, not mytasks") });
    const nowhere = world();
    nowhere.write({ vars: { TALLY_ORIGIN: "https://elsewhere.example.net" } });
    expect(await nowhere.setup()).toMatchObject({ code: 1, text: expect.stringContaining("is it a tally?") });
  });

  it("needs a deployed instance with an owner, and flags it knows", async () => {
    expect(await world({ audience: "other.example.com" }).setup()).toMatchObject({ code: 1, did: [], text: expect.stringContaining("deploy it from this instance file first") });
    const unowned = world();
    unowned.write({ owner: "" });
    expect(await unowned.setup()).toMatchObject({ code: 1, did: [], text: expect.stringContaining("names no owner") });
    for (const bad of [["--fund", "0"], ["--fund", "2.5"], ["--fnud", "5"], ["more"], ["--wait-s", "soon"]]) expect((await world().setup(bad)).code).toBe(2);
  });
});
