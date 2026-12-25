// The work loop (PLAN §8.5): ask for a task, do it while its lease is kept alive, report what
// happened, and ask again. SDK users give worker() a function that does a task; `todospace work`
// gives it one that runs a command (cli/src/work.ts).
import { explain, isLeaseLost, isPassing, type TodospaceClient } from "./client.ts";
import { LONGEST, cut } from "./limits.ts";
import type { InputOf, OperationName, ReplyOf } from "./operations.ts";
import type { LeaseGrant } from "./replies.ts";
import { ASK_LIMITS, BEATS_PER_LEASE, type FailureClass, type TryAgainReason } from "./tasks.ts";
import { HOUR_MS, pause } from "./time.ts";
import type { Sleep } from "./wake.ts";

type Given = Extract<ReplyOf<"ask_for_work">, { outcome: "task" }>;
/** A task as ask_for_work gives it. */
export type GivenTask = Given["task"];

type WithoutLease<R> = R extends unknown ? Omit<R, "organization" | "lease" | "fence"> : never;
/** What became of a task: report_done's input, but for the lease. effort_h is measured unless given. */
export type Outcome = WithoutLease<InputOf<"report_done">>;
/** For a task that was not worked on to its end: it is open again at once, for someone else. */
export interface GiveBack {
  give_back: string;
  /** Ask for no more either: this worker cannot work. */
  stop?: boolean;
}

/**
 * Does one task. The signal is aborted if the lease is lost, when the task may be someone else's:
 * stop, for nothing more will be reported. Throwing reports the task failed, or gives it back if
 * the worker was told to stop.
 */
export type Work = (task: GivenTask, signal: AbortSignal) => Promise<Outcome | GiveBack>;

/** What a worker says as it goes, for a log. */
export interface WorkerLog {
  started?: (task: GivenTask) => void;
  reported?: (task: GivenTask, reply: ReplyOf<"report_done">) => void;
  gaveBack?: (task: GivenTask) => void;
  lostLease?: (task: GivenTask) => void;
  nothingReady?: (reason: TryAgainReason) => void;
  /** It cannot sleep as it was to, and asks again and again instead. */
  cannotSleep?: (error: unknown) => void;
  /** A call that failed, and did not end the loop. */
  callFailed?: (operation: OperationName, error: unknown, task: GivenTask | null) => void;
}

export interface WorkerOptions {
  client: TodospaceClient;
  organization: string;
  /** What to ask with: queues, status and wait_s (default as long as an ask may be held). */
  ask?: Omit<InputOf<"ask_for_work">, "organization">;
  /** How to sleep until there is work, where the organization wakes workers (wake.ts: listenAt), in place of asking again and again. */
  sleep?: Sleep;
  /** Do at most one task, then stop. */
  once?: boolean;
  /** Aborted to stop: the task in hand is finished first, and no more are asked for. */
  stop?: AbortSignal;
  log?: WorkerLog;
}

/** What an ask waits to change: work that is ready, and that the worker can do. */
const WAITED_FOR: readonly TryAgainReason[] = ["no_ready_work", "no_matching_capability"];

/** Why a task comes back from a worker told to stop. */
export const WORKER_STOPPED = "the worker was stopped";

export interface Keeping {
  /** Aborted if the lease is gone. */
  lost: AbortSignal;
  /** Whether the lease must have lapsed: no heartbeat was answered for as long as it lasts, by this computer's clock. */
  lapsed: () => boolean;
  /** Send no more heartbeats. */
  stop: () => void;
}

/** What to do when a heartbeat is answered, or is not. */
export interface Heard {
  extended?: (lease: LeaseGrant) => void;
  failed?: (error: unknown) => void;
}

/** Keep a lease alive until stopped, at the pace each answer sets: an edited estimate or a new lease policy changes it. */
export function keepAlive(client: TodospaceClient, organization: string, { id, fence, heartbeat_every_s }: LeaseGrant, heard: Heard = {}): Keeping {
  const lost = new AbortController();
  let every_s = heartbeat_every_s;
  let answered = Date.now();
  let stopped = false;
  const beat = async () => {
    const sent = Date.now();
    try {
      const lease = await client.call("heartbeat", { organization, lease: id, fence });
      if (stopped) return;
      answered = sent;
      if (lease.heartbeat_every_s !== every_s) {
        every_s = lease.heartbeat_every_s;
        clearInterval(timer);
        timer = beating();
      }
      heard.extended?.(lease);
    } catch (e) {
      if (stopped) return;
      heard.failed?.(e);
      if (isLeaseLost(e)) lost.abort();
    }
  };
  const beating = () => setInterval(() => void beat(), every_s * 1000);
  let timer = beating();
  const stop = () => {
    stopped = true;
    clearInterval(timer);
  };
  return { lost: lost.signal, lapsed: () => Date.now() - answered >= every_s * 1000 * BEATS_PER_LEASE, stop };
}

async function giveBack({ client, organization, log }: WorkerOptions, { lease, task }: Given, reason: string): Promise<void> {
  try {
    await client.call("release", { organization, lease: lease.id, fence: lease.fence, reason: cut(reason, LONGEST.reason) });
    log?.gaveBack?.(task);
  } catch (e) {
    log?.callFailed?.("release", e, task);
  }
}

/**
 * Report what became of a task. While no answer comes, try again for as long as the lease may last:
 * the work is finished, and dropping it would have it done again. The key is the same each time, so
 * a report whose answer was lost is not made twice.
 */
async function deliver({ client, organization, log }: WorkerOptions, { lease, task }: Given, outcome: Outcome, keeping: Keeping): Promise<ReplyOf<"report_done">> {
  const idempotencyKey = crypto.randomUUID();
  for (;;) {
    try {
      return await client.call("report_done", { ...outcome, organization, lease: lease.id, fence: lease.fence }, { idempotencyKey });
    } catch (e) {
      if (!isPassing(e) || keeping.lapsed()) throw e;
      log?.callFailed?.("report_done", e, task);
      await pause(ASK_LIMITS.retry_after_s * 1000);
    }
  }
}

/** Do one leased task, to its report or its return. */
async function workOn(o: WorkerOptions, given: Given, work: Work): Promise<{ ok: boolean; then: "ask" | "wait" | "stop" }> {
  const { lease, task } = given;
  const keeping = keepAlive(o.client, o.organization, lease, { failed: (e) => o.log?.callFailed?.("heartbeat", e, task) });
  try {
    return await workAndReport(o, given, work, keeping);
  } finally {
    keeping.stop();
  }
}

const failedWith = (detail: string): Outcome => ({ outcome: "failed", failure: { class: "other" satisfies FailureClass, detail: cut(detail, LONGEST.notes) } });

async function workAndReport(o: WorkerOptions, given: Given, work: Work, keeping: Keeping): Promise<{ ok: boolean; then: "ask" | "wait" | "stop" }> {
  const { log, stop } = o;
  const { task } = given;
  log?.started?.(task);
  const started = Date.now();
  let result: Outcome | GiveBack;
  try {
    result = await work(task, keeping.lost);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    result = stop?.aborted ? { give_back: why } : failedWith(why);
  }
  if (keeping.lost.aborted) {
    log?.lostLease?.(task);
    return { ok: false, then: "ask" };
  }
  if ("give_back" in result) {
    await giveBack(o, given, result.give_back);
    // It is ready again now: asking at once would only bring it back.
    return { ok: false, then: result.stop ? "stop" : "wait" };
  }
  const effort_h = Math.round(((Date.now() - started) / HOUR_MS) * 1000) / 1000;
  const report = async (outcome: Outcome) => {
    const reply = await deliver(o, given, { effort_h, ...outcome }, keeping);
    log?.reported?.(task, reply);
    return { ok: reply.outcome !== "failed", then: "ask" } as const;
  };
  try {
    try {
      return await report(result);
    } catch (e) {
      if (isPassing(e) || isLeaseLost(e)) throw e;
      // Refused as it stands. The next ask would bring the task back, to be done again and refused
      // again, so it has failed: that is kept, and the task waits before anyone tries it.
      log?.callFailed?.("report_done", e, task);
      return await report(failedWith(`the report (${result.outcome}) was refused: ${explain(e)}`));
    }
  } catch (e) {
    log?.callFailed?.("report_done", e, task);
    // Still held, perhaps, and then the next ask brings it back: not at once.
    return { ok: false, then: isLeaseLost(e) ? "ask" : "wait" };
  }
}

/**
 * Work until told to stop. After an outage it asks again; it throws what an ask was refused with,
 * or why the first one got no answer, since a wrong address is likelier than an outage. Answers
 * whether it ended well: false when its last task was given back with `stop`, or, with `once`, was
 * not reported done or decomposed.
 *
 *     const client = createClient({ baseUrl: "https://todospace.example.com", headers: { authorization } });
 *     await worker({ client, organization, ask: { status: { capabilities: ["ts"] } } }, async (task, signal) => {
 *       await build(task.title, signal);
 *       return { outcome: "done", notes: "built" };
 *     });
 */
export async function worker(o: WorkerOptions, work: Work): Promise<boolean> {
  const ask: InputOf<"ask_for_work"> = { wait_s: ASK_LIMITS.max_wait_s, ...o.ask, organization: o.organization };
  let reached = false;
  let asleep = o.once ? undefined : o.sleep;
  /** Whether it was told how to sleep: then an ask need not be held first. */
  let sleeps = false;
  while (!o.stop?.aborted) {
    let given: ReplyOf<"ask_for_work">;
    try {
      given = await o.client.call("ask_for_work", { ...ask, ...(asleep ? { wake: true } : {}), ...(sleeps ? { wait_s: 0 } : {}) });
    } catch (e) {
      if (o.once || !reached || !isPassing(e)) throw e;
      o.log?.callFailed?.("ask_for_work", e, null);
      await pause(ASK_LIMITS.retry_after_s * 1000, o.stop);
      continue;
    }
    reached = true;
    if (given.outcome === "task") {
      if (o.stop?.aborted) {
        // Stopped while the ask was waiting: do not start on what it brought.
        await giveBack(o, given, WORKER_STOPPED);
        break;
      }
      const { ok, then } = await workOn(o, given, work);
      if (o.once || then === "stop") return ok;
      if (then === "wait") await pause(ASK_LIMITS.retry_after_s * 1000, o.stop);
      continue;
    }
    o.log?.nothingReady?.(given.reason);
    if (o.once) return true;
    const waited = !sleeps && ask.wait_s !== 0 && WAITED_FOR.includes(given.reason);
    sleeps = asleep !== undefined && given.wake !== undefined;
    if (asleep && given.wake) {
      try {
        await asleep(given.wake, o.stop);
        continue;
      } catch (e) {
        o.log?.cannotSleep?.(e);
        asleep = undefined;
        sleeps = false;
      }
    }
    // Waiting for work it can do already took wait_s; anything else, wait as told.
    if (!waited) await pause(given.retry_after_s * 1000, o.stop);
  }
  return true;
}
