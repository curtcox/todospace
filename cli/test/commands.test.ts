// Operation commands and `todospace work`, against a stand-in server (a fetch that answers by
// route). e2e/tests/cli.spec.ts runs the real thing against wrangler dev.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDEMPOTENCY_HEADER, LOCALDEV_SCHEME, LONGEST, MOST, WORK_EXIT } from "@todospace/spec";
import { main, type Runner } from "../src/cli.ts";
import { parseFlags } from "../src/flags.ts";
import { outcomeOf } from "../src/work.ts";

type Sent = { method: string; path: string; body: unknown; auth: string | null };
type Route = (sent: Sent) => { status?: number; body: unknown } | undefined;

const ORG = "org_test";
const GRANT = { id: "ls_1", fence: 1, expires_at: "2026-12-21T00:10:00Z", heartbeat_every_s: 1 };
const TASK = { id: "tsk_1", queue: "default", title: "Write it", body: "", state: "leased", view: null, needs: [], importance: 3, tags: [], est: null, value_curve: { kind: "standard" }, not_before: null, due: null, parent: null, related_to: null, external: null, attempts: 1, notes: 0, asks: null, inputs: [], inputs_cut: false, reported_by: "local:ana", created_at: "2026-12-21T00:00:00Z", why: "first" };

function server(route: Route) {
  const sent: Sent[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    const headers = new Headers(init?.headers);
    const s: Sent = { method: init?.method ?? "GET", path: u.pathname + u.search, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined, auth: headers.get("authorization") };
    sent.push(s);
    const r = route(s) ?? { status: 404, body: { error: { code: "not_found", message: `no route ${s.method} ${s.path}` } } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { sent, fetch };
}

async function cli(args: string[], fetch: typeof globalThis.fetch, extra: { run?: Runner; env?: Record<string, string>; stop?: AbortSignal } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (l) => out.push(l), err: (l) => err.push(l), env: { TODOSPACE_URL: "https://todospace.test", TODOSPACE_AS: "ana", TODOSPACE_ORG: ORG, ...extra.env }, fetch, ...(extra.run ? { run: extra.run } : {}), ...(extra.stop ? { stop: () => extra.stop! } : {}) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("flags", () => {
  it("reads values, bare flags and a command after --", () => {
    const p = parseFlags(["--wait-s", "5", "--json", "--queues=a,b", "x", "--", "make", "--fast"]);
    expect(Object.fromEntries(p.flags)).toEqual({ wait_s: "5", json: true, queues: "a,b" });
    expect(p.positional).toEqual(["x"]);
    expect(p.command).toEqual(["make", "--fast"]);
  });
});

describe("operation commands", () => {
  it("send the flags as the operation's input, typed by its schema, and print the reply", async () => {
    const { sent, fetch } = server((s) => (s.path.startsWith(`/v1/organizations/${ORG}/tasks`) ? { body: { tasks: [], next: null } } : undefined));
    const r = await cli(["tasks", "--state", "open", "--limit", "5", "--json"], fetch);
    expect(r).toMatchObject({ code: 0, out: '{"tasks":[],"next":null}' });
    expect(sent[0]).toMatchObject({ method: "GET", path: `/v1/organizations/${ORG}/tasks?state=open&limit=5`, auth: `${LOCALDEV_SCHEME} ana` });
  });

  it("take the path of a file for a field that holds one, and say what kind it is", async () => {
    const reply = { ref: "t256:x", url: null, bytes: 4, kept_until: null, microdollars: 0 };
    const { sent, fetch } = server((s) => (s.method === "POST" ? { body: reply } : undefined));
    const folder = mkdtempSync(join(tmpdir(), "todospace-publish-"));
    const [shot, odd, large] = ["Shot.PNG", "odd", "large.png"].map((n) => join(folder, n)) as [string, string, string];
    writeFileSync(shot, Uint8Array.of(0, 255, 62, 63));
    writeFileSync(odd, "ab");
    writeFileSync(large, new Uint8Array(MOST.file_bytes + 3));
    expect((await cli(["publish-content", "--file", shot], fetch)).code).toBe(0);
    expect((await cli(["publish-content", "--file", shot, "--type", "image/x-own"], fetch)).code).toBe(0);
    expect((await cli(["publish-content", "--file", odd], fetch)).code).toBe(0);
    expect(sent.map((s) => s.body)).toEqual([{ file: "AP8+Pw==", type: "image/png" }, { file: "AP8+Pw==", type: "image/x-own" }, { file: "YWI=" }]);
    const refused = await cli(["publish-content", "--file", large], fetch);
    expect(refused.code).toBe(2);
    expect(refused.err).toMatch(/^--file: .*large\.png is too large, with 2097155 bytes\. .*at most 2 MiB/);
    expect(await cli(["publish-content", "--file", join(folder, "none")], fetch)).toMatchObject({ code: 2 });
    expect(sent).toHaveLength(3);
    expect((await cli(["help", "publish-content"], fetch)).out).toContain("--file <path>");
  });

  it("take null for a field that may be taken away, and its own kind of value otherwise", async () => {
    const { why: _why, ...task } = TASK;
    const { sent, fetch } = server((s) => (s.method === "PATCH" ? { body: { ...task, unmet: 0 } } : undefined));
    const id = "tsk_01JFM3Z8Q4T5V6W7X8Y9ZABCDE";
    expect(await cli(["edit-task", "--task", id, "--est", "null", "--not-before", "null", "--title", "null"], fetch)).toMatchObject({ code: 0, err: "" });
    expect((await cli(["edit-task", "--task", id, "--est", '{"p50":2}', "--not-before", "2030-01-01T00:00:00Z"], fetch)).code).toBe(0);
    expect(sent.map((s) => s.body)).toEqual([{ est: null, not_before: null, title: "null" }, { est: { p50: 2 }, not_before: "2030-01-01T00:00:00Z" }]);
    expect((await cli(["help", "edit-task"], fetch)).out).toMatch(/--est <json>  Null for no estimate/);
  });

  it("take JSON for fields that hold objects, and defaults from an alias", async () => {
    const { sent, fetch } = server((s) => (s.method === "POST" ? { body: s.path.endsWith("/report") ? { outcome: "done", task: "tsk_1" } : { created: [{ id: "tsk_1", key: null }] } } : undefined));
    expect((await cli(["report", "--tasks", '[{"title":"Write it"}]'], fetch)).code).toBe(0);
    expect(sent[0]?.body).toEqual({ tasks: [{ title: "Write it" }] });
    expect((await cli(["done", "--lease", "ls_1", "--fence", "2", "--dry-run"], fetch)).code).toBe(0);
    expect(sent[1]).toMatchObject({ path: `/v1/organizations/${ORG}/leases/ls_1/report?dry_run=true`, body: { outcome: "done", fence: 2 } });
    expect((await cli(["done", "--lease", "ls_1", "--fence", "2", "--dry-run=false"], fetch)).code).toBe(0);
    expect(sent[2]?.path).toBe(`/v1/organizations/${ORG}/leases/ls_1/report`);
  });

  it("take the fields of what an ask says of its worker as flags, beside its JSON", async () => {
    const { sent, fetch } = server(() => ({ body: { outcome: "try_again_later", retry_after_s: 60, reason: "nothing_ready" } }));
    expect(await cli(["ask", "--queues", "a", "--capabilities", "ts,tests", "--max-tasks", "1"], fetch)).toMatchObject({ code: 0, err: "" });
    expect(await cli(["ask", "--status", '{"note":"here"}', "--capabilities", "ts"], fetch)).toMatchObject({ code: 0, err: "" });
    expect(await cli(["ask"], fetch)).toMatchObject({ code: 0, err: "" });
    expect(sent.map((s) => s.body)).toEqual([{ queues: ["a"], status: { capabilities: ["ts", "tests"], max_tasks: 1 } }, { status: { note: "here", capabilities: ["ts"] } }, {}]);
    expect(await cli(["ask", "--max-tasks", "0"], fetch)).toMatchObject({ code: 2, err: "ask_for_work: max-tasks must be at least 1" });
  });

  it("take one task to report as flags, and not beside a list of them", async () => {
    const { sent, fetch } = server(() => ({ body: { created: [{ id: "tsk_1", key: null }] } }));
    expect(await cli(["report", "--title", "Write it", "--needs", "ts,docs", "--importance", "5", "--est", '{"p50":2}'], fetch)).toMatchObject({ code: 0, err: "" });
    expect(sent.map((s) => s.body)).toEqual([{ tasks: [{ title: "Write it", needs: ["ts", "docs"], importance: 5, est: { p50: 2 } }] }]);
    expect(await cli(["report", "--needs", "ts"], fetch)).toMatchObject({ code: 2, err: "report_needed: title is required" });
    expect(await cli(["report"], fetch)).toMatchObject({ code: 2, err: "report_needed: title is required" });
    expect(await cli(["report", "--tasks", '[{"title":"A"}]', "--title", "B"], fetch)).toMatchObject({ code: 2, err: expect.stringContaining("--title describes the one task") });
    expect(sent).toHaveLength(1);
    expect((await cli(["help", "report"], fetch)).out).toMatch(/in place of --tasks, for one of them:\n.*\n {2}--title <string> {2}required/);
  });

  it("find the lease and fence of the task they name", async () => {
    const { sent, fetch } = server((s) => {
      if (s.path.endsWith("/leases")) return { body: { leases: [{ lease: { ...GRANT, id: "ls_9", fence: 4 }, task: { ...TASK, id: "tsk_9" } }, { lease: GRANT, task: TASK }] } };
      return { body: { outcome: "done", task: "tsk_9" } };
    });
    expect(await cli(["done", "--task", "tsk_9", "--notes", "Checked"], fetch)).toMatchObject({ code: 0, err: "" });
    expect(sent.at(-1)).toMatchObject({ path: `/v1/organizations/${ORG}/leases/ls_9/report`, body: { outcome: "done", fence: 4, notes: "Checked" } });
    const calls = sent.length;
    expect(await cli(["release", "--task", "tsk_2"], fetch)).toMatchObject({ code: 1, err: "you hold no lease on tsk_2: you hold tsk_9, tsk_1" });
    expect(await cli(["heartbeat", "--task", "tsk_9", "--fence", "4"], fetch)).toMatchObject({ code: 2, err: "--task stands for --lease and --fence: give one or the other" });
    expect(sent).toHaveLength(calls + 1);
    // A task is a field of its own where no lease is asked for.
    await cli(["add-note", "--task", "tsk_01JFM3Z8Q4T5V6W7X8Y9ZABCDE", "--text", "x"], fetch);
    expect(sent.at(-1)?.path).toContain("/tasks/tsk_01JFM3Z8Q4T5V6W7X8Y9ZABCDE/");
  });

  it("refuse bad flags before calling, and say what the server refused", async () => {
    const { sent, fetch } = server(() => ({ status: 403, body: { error: { code: "not_a_member", message: "local:ana is not a member" } } }));
    expect(await cli(["tasks", "--nope", "1"], fetch)).toMatchObject({ code: 2, err: "list_tasks has no --nope: see todospace help list_tasks" });
    expect(await cli(["tasks", "--constructor", "1"], fetch)).toMatchObject({ code: 2, err: expect.stringContaining("has no --constructor") });
    expect(await cli(["tasks", "--limit", "many"], fetch)).toMatchObject({ code: 2, err: expect.stringContaining("limit must be") });
    expect(await cli(["tasks", "--json", "open"], fetch)).toMatchObject({ code: 2, err: "--json takes no value, not open" });
    for (const flag of ["--idempotency-key", "--input", "--as", "--url"]) expect(await cli(["report", "--tasks", '[{"title":"T"}]', flag], fetch)).toMatchObject({ code: 2, err: `${flag} needs a value` });
    expect(await cli(["tasks", "--reported-by", "ana", "--reported_by=bo"], fetch)).toMatchObject({ code: 2, err: "--reported-by is given twice" });
    expect(await cli(["work", "--queues", "a", "--queues", "b", "--", "make"], fetch)).toMatchObject({ code: 2, err: "--queues is given twice" });
    expect(sent).toHaveLength(0);
    expect(await cli(["tasks"], fetch)).toMatchObject({ code: 1, err: "not_a_member: local:ana is not a member" });
    expect(await cli(["tasks"], fetch, { env: { TODOSPACE_URL: "" } })).toMatchObject({ code: 2, err: expect.stringContaining("TODOSPACE_URL") });
  });

  it("explain themselves", async () => {
    const all = await cli(["help"], server(() => undefined).fetch);
    expect(all.out).toContain("ask-for-work (ask): Ask for a task");
    const one = await cli(["help", "ask"], server(() => undefined).fetch);
    expect(one.out).toContain("--wait-s <integer>");
    expect(one.out).toContain("--organization <string>  required. The organization. default $TODOSPACE_ORG");
  });
});

describe("todospace work", () => {
  const worker = (report: unknown[], opts: { lose?: boolean } = {}) =>
    server((s) => {
      if (s.path.endsWith("/work/ask")) return { body: { outcome: "task", lease: GRANT, task: TASK, resumed: false } };
      if (s.path.endsWith("/heartbeat")) return opts.lose ? { status: 409, body: { error: { code: "lease_lost", message: "gone" } } } : { body: GRANT };
      if (s.path.endsWith("/report")) {
        report.push(s.body);
        return { body: { outcome: "done", task: TASK.id } };
      }
      return undefined;
    });

  it("runs the command with the task, and reports done", async () => {
    const reports: unknown[] = [];
    const { fetch } = worker(reports);
    let seen: { env: Record<string, string>; stdin: string } | null = null;
    const run: Runner = async (_command, env, stdin) => {
      seen = { env, stdin };
      return { code: WORK_EXIT.done, stdout: "" };
    };
    const r = await cli(["work", "--once", "--", "make"], fetch, { run });
    expect(r.code).toBe(0);
    expect(seen).toMatchObject({ env: { TODOSPACE_TASK_ID: "tsk_1", TODOSPACE_TASK_TITLE: "Write it" }, stdin: JSON.stringify(TASK) });
    expect(reports).toEqual([{ fence: 1, outcome: "done", effort_h: 0 }]);
  });

  it("heartbeats while the command runs, and stops it when the lease is lost", async () => {
    const reports: unknown[] = [];
    const { sent, fetch } = worker(reports, { lose: true });
    const run: Runner = (_c, _e, _s, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve({ code: null, stdout: "" })));
    const r = await cli(["work", "--once", "--", "sleep", "60"], fetch, { run });
    expect(r.code).toBe(1);
    expect(r.err).toContain("lost the lease on tsk_1");
    expect(sent.filter((s) => s.path.endsWith("/heartbeat"))).toHaveLength(1);
    expect(reports).toEqual([]);
  }, 5000);

  it("reads the exit code as the outcome", () => {
    expect(outcomeOf(WORK_EXIT.decomposed, "[a] One\nTwo after: a\n")).toEqual({ outcome: "decomposed", parts: [{ key: "a", title: "One" }, { title: "Two", after: ["a"] }] });
    expect(outcomeOf(WORK_EXIT.decomposed, "")).toMatchObject({ outcome: "failed" });
    expect(outcomeOf(WORK_EXIT.done, "Built it")).toEqual({ outcome: "done" });
    expect(outcomeOf(1, "")).toEqual({ outcome: "failed", failure: { class: "other", detail: "exited 1" } });
  });

  it("takes what the command prints for the result, if told to", async () => {
    const asks = { choices: ["this", "that"] };
    const { done } = WORK_EXIT;
    expect(outcomeOf(done, " that\n", asks)).toEqual({ outcome: "done", result: { choice: "that" } });
    expect(outcomeOf(done, "neither\n", asks)).toEqual({ outcome: "done", result: { text: "neither" } });
    expect(outcomeOf(done, "\n", asks)).toMatchObject({ outcome: "failed", failure: { detail: "exited 0, but printed no answer to what the task asks" } });
    expect(outcomeOf(done, "\n", null)).toEqual({ outcome: "done" });
    const reports: unknown[] = [];
    const r = await cli(["work", "--once", "--result", "--", "make"], worker(reports).fetch, { run: async () => ({ code: done, stdout: "x".repeat(LONGEST.notes + 1) }) });
    expect(r).toMatchObject({ code: 0, err: expect.stringContaining("its result is cut") });
    expect(reports).toMatchObject([{ outcome: "done", result: { text: expect.stringMatching(/^x+…?$/) } }]);
  });

  it("refuses flags it does not know, stray arguments and bad values, before asking", async () => {
    const { sent, fetch } = server(() => undefined);
    for (const [args, said] of [
      [["--capability", "ts"], "work does not take --capability"],
      [["make"], "work does not take make"],
      [["--wait-s", "soon"], "wait-s must be an integer"],
      [["--wait-s", "99"], "wait-s must be at most 25"],
      [["--queues"], "--queues needs a value"],
    ] as const) {
      expect(await cli(["work", ...args, "--", "make"], fetch, { run: async () => ({ code: 0, stdout: "" }) })).toMatchObject({ code: 2, err: expect.stringContaining(said) });
    }
    expect(await cli(["tasks", "open"], fetch)).toMatchObject({ code: 2, err: "list_tasks takes only flags, not open: see todospace help list_tasks" });
    expect(sent).toHaveLength(0);
  });

  it("reports again, with the same key, when the connection drops", async () => {
    const reports: unknown[] = [];
    const up = worker(reports);
    const keys: (string | null)[] = [];
    const fetch: typeof globalThis.fetch = async (url, init) => {
      if (!String(url).endsWith("/report")) return up.fetch(url, init);
      keys.push(new Headers(init?.headers).get(IDEMPOTENCY_HEADER));
      if (keys.length === 1) throw new TypeError("fetch failed");
      return up.fetch(url, init);
    };
    expect((await cli(["work", "--once", "--", "make"], fetch, { run: async () => ({ code: WORK_EXIT.done, stdout: "" }) })).code).toBe(0);
    expect(reports).toHaveLength(1);
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(keys[0]).not.toBeNull();
  });

  describe("over a long run", () => {
    afterEach(() => {
      vi.useRealTimers();
    });
    const noWork = { body: { outcome: "try_again_later", retry_after_s: 1, reason: "no_ready_work" } };
    const run: Runner = async () => ({ code: WORK_EXIT.done, stdout: "" });

    it("asks again after an outage, once it has been answered, and leaves nothing on the stop signal", async () => {
      vi.useFakeTimers();
      const stop = new AbortController();
      const listening = { now: 0, most: 0 };
      const { addEventListener: add, removeEventListener: remove } = stop.signal;
      stop.signal.addEventListener = (...a: Parameters<typeof add>) => (listening.most = Math.max(listening.most, ++listening.now), add.apply(stop.signal, a));
      stop.signal.removeEventListener = (...a: Parameters<typeof remove>) => (listening.now--, remove.apply(stop.signal, a));
      let asks = 0;
      const { fetch } = server(() => {
        asks += 1;
        if (asks === 20) stop.abort();
        // The client gives up on the third 503 in a row: asks 5 to 7 are one outage.
        return asks >= 5 && asks <= 7 ? { status: 503, body: { error: { code: "unavailable", message: "deploying" } } } : noWork;
      });
      const done = cli(["work", "--wait-s", "0", "--", "make"], fetch, { run, stop: stop.signal });
      await vi.advanceTimersByTimeAsync(120_000);
      const r = await done;
      expect(r).toMatchObject({ code: 0, err: expect.stringContaining("ask_for_work: unavailable: deploying") });
      expect(asks).toBe(20);
      expect(listening).toEqual({ now: 0, most: 1 });
    });

    it("stops at once when refused, or when it was never answered", async () => {
      const refused = server(() => ({ status: 403, body: { error: { code: "not_a_member", message: "no" } } }));
      expect((await cli(["work", "--", "make"], refused.fetch, { run })).code).toBe(1);
      expect(refused.sent).toHaveLength(1);
      vi.useFakeTimers();
      const down = cli(["work", "--", "make"], async () => Promise.reject(new TypeError("fetch failed")), { run });
      await vi.advanceTimersByTimeAsync(5000);
      expect(await down).toMatchObject({ code: 1, err: "ask_for_work: fetch failed" });
    });
  });

  it("gives back a task it will not work on: one that came after it was stopped, or whose command cannot start", async () => {
    const giving = () => server((s) => (s.path.endsWith("/work/ask") ? { body: { outcome: "task", lease: GRANT, task: TASK, resumed: false } } : s.path.endsWith("/release") ? { body: { released: true } } : undefined));
    const released = (sent: Sent[]) => sent.filter((s) => s.path.endsWith("/release")).map((s) => s.body);

    const stop = new AbortController();
    const late = giving();
    const stopping: typeof globalThis.fetch = (url, init) => (stop.abort(), late.fetch(url, init));
    const ran: string[] = [];
    const run: Runner = async (command) => (ran.push(...command), { code: WORK_EXIT.done, stdout: "" });
    expect((await cli(["work", "--", "make"], stopping, { run, stop: stop.signal })).code).toBe(0);
    expect(ran).toEqual([]);
    expect(released(late.sent)).toEqual([{ fence: 1, reason: "the worker was stopped" }]);

    const broken = giving();
    expect(await cli(["work", "--", "nosuch"], broken.fetch, { run: async () => Promise.reject(new Error("spawn nosuch ENOENT")) })).toMatchObject({ code: 1, err: expect.stringContaining("spawn nosuch ENOENT") });
    expect(released(broken.sent)).toEqual([{ fence: 1, reason: "the worker could not run its command" }]);
  });

  it("needs a command and an organization", async () => {
    expect((await cli(["work"], server(() => undefined).fetch)).code).toBe(2);
    expect((await cli(["work", "--", "make"], server(() => undefined).fetch, { env: { TODOSPACE_ORG: "" } })).code).toBe(2);
  });
});
