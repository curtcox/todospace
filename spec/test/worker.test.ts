// The work loop, against a stand-in client. cli/test/commands.test.ts drives the same loop through
// `todospace work`: outages, stopping and commands that cannot start.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TodospaceError, type CallOptions, type TodospaceClient } from "../src/client.ts";
import type { InputOf, OperationName } from "../src/operations.ts";
import { ASK_LIMITS } from "../src/tasks.ts";
import { worker, type Work } from "../src/worker.ts";

const LEASE = { id: "ls_1", fence: 3, expires_at: "2026-12-22T00:10:00Z", heartbeat_every_s: 10 };
const gives = (title: string) => ({ outcome: "task", lease: LEASE, task: { id: "tsk_1", title }, resumed: false });
const NOTHING = { outcome: "try_again_later", retry_after_s: 7, reason: "no_ready_work" };
const refused = (status: number, code: string) => new TodospaceError(status, { error: { code, message: code } });

/** A client that answers each operation from its list, repeating the last answer; an Error is thrown. */
function standIn(answers: Partial<Record<OperationName, unknown[]>>) {
  const sent: { name: OperationName; input: unknown; at: number; idempotencyKey?: string }[] = [];
  const start = Date.now();
  const client = {
    call: async (name: OperationName, input: unknown, extra: CallOptions = {}) => {
      sent.push({ name, input, at: (Date.now() - start) / 1000, ...extra });
      const list = answers[name] ?? [name === "heartbeat" ? LEASE : {}];
      const answer = list.length > 1 ? list.shift() : list[0];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as TodospaceClient;
  return { client, sent, of: (name: OperationName) => sent.filter((s) => s.name === name) };
}
const done: Work = async () => ({ outcome: "done" });
const organization = "org_1";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a worker", () => {
  it("keeps a lease at the pace the last heartbeat set, which an edited estimate changes", async () => {
    const { client, of } = standIn({ ask_for_work: [gives("a")], heartbeat: [LEASE, { ...LEASE, heartbeat_every_s: 3 }, { ...LEASE, heartbeat_every_s: 3 }, { ...LEASE, heartbeat_every_s: 20 }], report_done: [{ outcome: "done", task: "tsk_1" }] });
    const ended = worker({ client, organization, once: true }, async () => {
      await new Promise((r) => setTimeout(r, 70_000));
      return { outcome: "done" };
    });
    await vi.advanceTimersByTimeAsync(80_000);
    expect(await ended).toBe(true);
    expect(of("heartbeat").map((s) => s.at)).toEqual([10, 20, 23, 26, 46, 66]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports finished work again until someone approves it, and not as failed", async () => {
    const waits = new TodospaceError(403, { error: { code: "step_up_required", message: "wait", reason: "approval_pending", retry_after_s: 5 } });
    const { client, of } = standIn({ ask_for_work: [gives("a")], report_done: [waits, waits, { outcome: "done", task: "tsk_1" }] });
    const ended = worker({ client, organization, once: true }, done);
    await vi.advanceTimersByTimeAsync(3 * ASK_LIMITS.retry_after_s * 1000);
    expect(await ended).toBe(true);
    expect(of("report_done").map((s) => (s.input as { outcome: string }).outcome)).toEqual(["done", "done", "done"]);
    expect(new Set(of("report_done").map((s) => s.idempotencyKey)).size).toBe(1);
  });

  it("asks, does the task and reports it with the time it took, until stopped", async () => {
    const stop = new AbortController();
    const { client, sent, of } = standIn({ ask_for_work: [gives("a"), gives("b")], report_done: [{ outcome: "done", task: "tsk_1" }] });
    const seen: string[] = [];
    const ended = worker({ client, organization, ask: { queues: ["docs"] }, stop: stop.signal }, async (task) => {
      seen.push(task.title);
      await new Promise((r) => setTimeout(r, 36_000));
      if (task.title === "b") stop.abort();
      return { outcome: "done", notes: `did ${task.title}`, ...(task.title === "b" ? { effort_h: 2 } : {}) };
    });
    await vi.advanceTimersByTimeAsync(80_000);
    expect(await ended).toBe(true);
    expect(seen).toEqual(["a", "b"]);
    expect(of("ask_for_work").map((s) => s.input)).toEqual(Array(2).fill({ organization, queues: ["docs"], wait_s: ASK_LIMITS.max_wait_s }));
    const report = { organization, lease: "ls_1", fence: 3, outcome: "done" };
    expect(of("report_done").map((s) => s.input)).toEqual([{ ...report, notes: "did a", effort_h: 0.01 }, { ...report, notes: "did b", effort_h: 2 }]);
    // Alive for as long as each was worked on, and no longer.
    expect(of("heartbeat").map((s) => s.at)).toEqual([10, 20, 30, 46, 56, 66]);
    expect(vi.getTimerCount()).toBe(0);
    expect(sent.at(-1)?.name).toBe("report_done");
  });

  it("tells the work its lease is lost, and reports nothing of it", async () => {
    const { client, of } = standIn({ ask_for_work: [gives("a")], heartbeat: [refused(503, "unavailable"), refused(409, "lease_lost")] });
    const lost: string[] = [];
    const ended = worker({ client, organization, once: true, log: { lostLease: (t) => lost.push(t.title) } }, (_task, signal) =>
      new Promise((resolve) => signal.addEventListener("abort", () => resolve({ outcome: "done" }))));
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await ended).toBe(false);
    expect(lost).toEqual(["a"]);
    expect(of("heartbeat")).toHaveLength(2);
    expect([...of("report_done"), ...of("release")]).toEqual([]);
  });

  it("reports a task whose work throws as failed; one stopped in the middle it gives back", async () => {
    const failing = standIn({ ask_for_work: [gives("a")], report_done: [{ outcome: "failed", task: "tsk_1", not_before: null }] });
    expect(await worker({ client: failing.client, organization, once: true }, async () => Promise.reject(new Error("x".repeat(30_000))))).toBe(false);
    const { failure } = failing.of("report_done")[0]?.input as Extract<InputOf<"report_done">, { outcome: "failed" }>;
    expect(failure).toEqual({ class: "other", detail: "x".repeat(20_000) });

    const stop = new AbortController();
    const stopped = standIn({ ask_for_work: [gives("a")] });
    await worker({ client: stopped.client, organization, stop: stop.signal }, async () => {
      stop.abort();
      throw new Error("interrupted");
    });
    expect(stopped.of("release").map((s) => s.input)).toEqual([{ organization, lease: "ls_1", fence: 3, reason: "interrupted" }]);
    expect(stopped.of("report_done")).toEqual([]);
  });

  it("does not ask at once for what it gave back or could not report, and stops if told it cannot work", async () => {
    const stop = new AbortController();
    const { client, of } = standIn({ ask_for_work: [gives("a"), gives("b"), NOTHING], report_done: [refused(422, "validation_failed")] });
    const ended = worker({ client, organization, ask: { wait_s: 0 }, stop: stop.signal }, async (t) => (t.title === "a" ? { give_back: "not mine" } : { outcome: "done" }));
    await vi.advanceTimersByTimeAsync(68_000);
    stop.abort();
    expect(await ended).toBe(true);
    expect(of("ask_for_work").map((s) => s.at)).toEqual([0, 30, 60, 67]);

    const broken = standIn({ ask_for_work: [gives("a")] });
    expect(await worker({ client: broken.client, organization }, async () => ({ give_back: "no compiler", stop: true }))).toBe(false);
    expect(broken.sent.map((s) => s.name)).toEqual(["ask_for_work", "release"]);
  });

  it("reports finished work once the instance is back, keeping its lease and one key until then", async () => {
    const down = refused(503, "unavailable");
    const { client, of } = standIn({ ask_for_work: [gives("a")], heartbeat: [LEASE], report_done: [down, new TypeError("no connection"), { outcome: "done", task: "tsk_1" }] });
    const ended = worker({ client, organization, once: true }, done);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(await ended).toBe(true);
    expect(of("report_done").map((s) => s.at)).toEqual([0, 30, 60]);
    // One key: a report that was made though its answer was lost is not made again.
    const keys = of("report_done").map((s) => s.idempotencyKey);
    expect(keys[0]).toBeTypeOf("string");
    expect(new Set(keys).size).toBe(1);
    expect(of("heartbeat").length).toBeGreaterThanOrEqual(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops trying to report once its lease must have lapsed", async () => {
    const down = refused(503, "unavailable");
    const { client, of } = standIn({ ask_for_work: [gives("a")], heartbeat: [LEASE, down], report_done: [down] });
    const ended = worker({ client, organization, once: true }, done);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(await ended).toBe(false);
    // Three beats of 10 s after the last one that was answered, at 10 s.
    expect(of("report_done").map((s) => s.at)).toEqual([0, 30, 60]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports a task failed when its report is refused, so the work is not done over and over", async () => {
    const { client, of } = standIn({ ask_for_work: [gives("a")], report_done: [refused(422, "validation_failed"), { outcome: "failed", task: "tsk_1", not_before: null }] });
    expect(await worker({ client, organization, once: true }, async () => ({ outcome: "done", effort_h: -1 }))).toBe(false);
    expect(of("report_done").map((s) => s.input)).toEqual([
      { organization, lease: "ls_1", fence: 3, outcome: "done", effort_h: -1 },
      { organization, lease: "ls_1", fence: 3, outcome: "failed", effort_h: 0, failure: { class: "other", detail: "the report (done) was refused: validation_failed" } },
    ]);
    const [first, second] = of("report_done").map((s) => s.idempotencyKey);
    expect(second).not.toBe(first);
  });

  it("asks again at once after an ask that waited for work it can do, and waits when told to for any other reason", async () => {
    const stop = new AbortController();
    const no = (reason: string) => ({ ...NOTHING, reason });
    const { client, of } = standIn({ ask_for_work: [no("no_ready_work"), no("no_matching_capability"), no("rate_limited"), no("wip_limit_reached")] });
    const ended = worker({ client, organization, stop: stop.signal }, done);
    await vi.advanceTimersByTimeAsync(8000);
    stop.abort();
    expect(await ended).toBe(true);
    expect(of("ask_for_work").map((s) => s.at)).toEqual([0, 0, 0, 7]);
  });

  it("throws what an ask is refused with", async () => {
    const { client } = standIn({ ask_for_work: [refused(403, "not_a_member")] });
    await expect(worker({ client, organization }, done)).rejects.toMatchObject({ code: "not_a_member" });
  });

  it("sleeps until woken where it is told how, and then holds no ask", async () => {
    const stop = new AbortController();
    const wake = { topic: "@ana/work", tag: "w_1", since: 1, recheck_s: 600 };
    const { client, of } = standIn({ ask_for_work: [{ ...NOTHING, wake }, { ...NOTHING, wake }, NOTHING, { ...NOTHING, wake }] });
    let slept = 0;
    const sleep = async () => {
      if (++slept === 3) stop.abort();
      await new Promise((r) => setTimeout(r, 100_000));
    };
    const ended = worker({ client, organization, sleep, stop: stop.signal }, done);
    await vi.advanceTimersByTimeAsync(400_000);
    expect(await ended).toBe(true);
    const held = ASK_LIMITS.max_wait_s;
    // Told nothing of a topic, it holds its asks again.
    expect(of("ask_for_work").map((s) => [s.at, (s.input as InputOf<"ask_for_work">).wait_s, (s.input as InputOf<"ask_for_work">).wake])).toEqual([[0, held, true], [100, 0, true], [200, 0, true], [207, held, true]]);
  });

  it("asks again and again once it cannot sleep", async () => {
    const stop = new AbortController();
    const wake = { topic: "@ana/work", tag: "w_1", since: 1, recheck_s: 600 };
    const { client, of } = standIn({ ask_for_work: [{ ...NOTHING, wake }, NOTHING, refused(403, "not_a_member")] });
    const told: unknown[] = [];
    await expect(worker({ client, organization, sleep: () => Promise.reject(new Error("HTTP 403")), stop: stop.signal, log: { cannotSleep: (e) => told.push(e) } }, done)).rejects.toThrow("not_a_member");
    expect(told).toEqual([new Error("HTTP 403")]);
    expect(of("ask_for_work").map((s) => (s.input as InputOf<"ask_for_work">).wake)).toEqual([true, undefined, undefined]);
  });
});
