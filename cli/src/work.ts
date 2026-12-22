// `todospace work -- <command>` (PLAN §8.4): a worker loop for scripts and agents. It asks for a
// task, runs the command with the task in its environment and on its stdin, heartbeats while it
// runs, and reports what the exit code says (WORK_EXIT): done, decomposed into the parts the
// command printed, or failed. Stopped (Ctrl-C), it asks for no more, and gives back a task it
// was stopped in the middle of rather than failing it. It asks again after an outage.
import { ASK_LIMITS, ORGANIZATION_FIELD, QUEUES_FIELD, WAIT_FIELD, WORK_EXIT, isLeaseLost, isPassing, list, parts, validate, type FailureClass, type InputOf, type LeaseGrant, type OperationName, type ReplyOf, type TodospaceClient } from "@todospace/spec";
import { ENV, commandOperation, connect, refusal, requireValid, type GlobalFlag } from "./call.ts";
import { flagName, parseFlags } from "./flags.ts";
import type { Io, Runner } from "./io.ts";

/** What the command learns of its task, beside the JSON on its stdin. */
const TASK_ENV = { task: "TODOSPACE_TASK", id: "TODOSPACE_TASK_ID", title: "TODOSPACE_TASK_TITLE" } as const;

export const WORK_USAGE = [
  "usage: todospace work [--organization <id>] [--capabilities a,b] [--queues a,b] [--wait-s <s>] [--once] -- <command> [args...]",
  `  The command gets its task as JSON on stdin and in $${TASK_ENV.task}, with $${TASK_ENV.id} and $${TASK_ENV.title}.`,
  `  Exit ${String(WORK_EXIT.done)}: done. Exit ${String(WORK_EXIT.decomposed)}: decomposed into the parts it printed, one per line ("[a] First", "Then after: a"). Other: failed.`,
  `  --wait-s  How long each ask waits for work to become ready (default ${String(ASK_LIMITS.max_wait_s)}).`,
  "  --once  Work at most one task, then stop.",
];

/** The flags `todospace work` takes, as fields: what it asks with, --once, and whom it calls. */
const WORK_FLAGS = [ORGANIZATION_FIELD, "capabilities", QUEUES_FIELD, WAIT_FIELD, "once", ...(["url", "as"] satisfies GlobalFlag[])];

type Given = Extract<ReplyOf<"ask_for_work">, { outcome: "task" }>;
type Report = InputOf<"report_done">;
type OutcomeOf<R> = R extends unknown ? Omit<R, "organization" | "lease" | "fence" | "effort_h" | "evidence" | "notes"> : never;
/** What a report says happened, without the lease it is on. */
export type Outcome = OutcomeOf<Report>;

const FAILED_OTHER = "other" satisfies FailureClass;
const HOUR_MS = 3_600_000;

/** What the command's exit says to report. */
export function outcomeOf(code: number | null, stdout: string): Outcome {
  if (code === WORK_EXIT.done) return { outcome: "done" };
  if (code === WORK_EXIT.decomposed) {
    const found = parts(stdout);
    if (found.length > 0) return { outcome: "decomposed", parts: found };
    return { outcome: "failed", failure: { class: FAILED_OTHER, detail: `exited ${String(code)} to decompose, but printed no parts` } };
  }
  return { outcome: "failed", failure: { class: FAILED_OTHER, detail: code === null ? "stopped by a signal" : `exited ${String(code)}` } };
}

/** Heartbeat every heartbeat_every_s until stopped; aborts `lost` if the lease is gone. */
function keepAlive(client: TodospaceClient, organization: string, grant: LeaseGrant, lost: AbortController, io: Io): () => void {
  let fence = grant.fence;
  const timer = setInterval(() => {
    client.call("heartbeat", { organization, lease: grant.id, fence }).then(
      (g) => (fence = g.fence),
      (e: unknown) => {
        io.err(`heartbeat: ${refusal(e)}`);
        if (isLeaseLost(e)) lost.abort();
      },
    );
  }, grant.heartbeat_every_s * 1000);
  return () => clearInterval(timer);
}

/** Release a task that was not worked on to its end. */
async function giveBack(client: TodospaceClient, on: InputOf<"release">, task: Given["task"], io: Io): Promise<void> {
  try {
    await client.call("release", on);
    io.err(`gave ${task.id} back`);
  } catch (e) {
    io.err(`release ${task.id}: ${refusal(e)}`);
  }
}

/** Run one leased task to its report. Answers whether it was reported done or decomposed. */
async function workOn(client: TodospaceClient, organization: string, given: Given, command: readonly string[], run: Runner, io: Io): Promise<boolean> {
  const { lease, task } = given;
  io.err(`working on ${task.id}: ${task.title}`);
  const lost = new AbortController();
  const stopKeeping = keepAlive(client, organization, lease, lost, io);
  const started = Date.now();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(io.env ?? {})) if (v !== undefined) env[k] = v;
  Object.assign(env, { [TASK_ENV.task]: JSON.stringify(task), [TASK_ENV.id]: task.id, [TASK_ENV.title]: task.title });
  const on = { organization, lease: lease.id, fence: lease.fence };
  const result = await run(command, env, JSON.stringify(task), lost.signal)
    .finally(stopKeeping)
    .catch(async (e: unknown) => {
      // The command never ran: someone else may be able to do the task.
      await giveBack(client, on, task, io);
      throw e;
    });
  if (lost.signal.aborted) {
    io.err(`lost the lease on ${task.id}: it was not reported`);
    return false;
  }
  if (io.stop?.aborted && result.code !== WORK_EXIT.done && result.code !== WORK_EXIT.decomposed) {
    await giveBack(client, on, task, io);
    return false;
  }
  try {
    const outcome = outcomeOf(result.code, result.stdout);
    const effort_h = Math.round(((Date.now() - started) / HOUR_MS) * 1000) / 1000;
    const reply = await client.call("report_done", { ...on, ...outcome, effort_h });
    io.err(`${task.id}: ${reply.outcome}${reply.outcome === "decomposed" ? ` into ${reply.parts.join(", ")}` : ""}`);
    return reply.outcome !== "failed";
  } catch (e) {
    io.err(`report on ${task.id}: ${refusal(e)}`);
    return false;
  }
}

/** Wait, or less if stopped. It takes its listener off the signal, which a long run waits on many times. */
const sleep = (ms: number, stop?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (stop?.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      stop?.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    stop?.addEventListener("abort", done);
  });

/** The loop. Exit 0 when stopped or, with --once, when its one task was done or decomposed (or none was ready). */
export async function workCommand(argv: readonly string[], io: Io): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const unknown = [...[...flags.keys()].filter((f) => !WORK_FLAGS.includes(f)).map((f) => `--${flagName(f)}`), ...positional][0];
  if (unknown !== undefined) {
    io.err(`work does not take ${unknown}: see todospace help work`);
    return 2;
  }
  const given = flags.get(ORGANIZATION_FIELD) ?? io.env?.[ENV.organization];
  const organization = typeof given === "string" && given !== "" ? given : null;
  if (command.length === 0 || organization === null) {
    for (const line of WORK_USAGE) io.err(line);
    if (organization === null) io.err(`  Name the organization with --organization or $${ENV.organization}.`);
    return 2;
  }
  const run = io.run;
  if (!run) throw new Error("this CLI cannot run commands");
  const capabilities = flags.get("capabilities");
  const queues = flags.get(QUEUES_FIELD);
  const wait = flags.get(WAIT_FIELD) ?? String(ASK_LIMITS.max_wait_s);
  const ask: InputOf<"ask_for_work"> = {
    organization,
    wait_s: Number(wait === true ? NaN : wait),
    ...(typeof capabilities === "string" ? { status: { capabilities: list(capabilities) } } : {}),
    ...(typeof queues === "string" ? { queues: list(queues) } : {}),
  };
  let client: TodospaceClient;
  try {
    for (const f of ["capabilities", QUEUES_FIELD]) if (flags.get(f) === true) throw new Error(`--${f} needs a value`);
    const asking = commandOperation("ask_for_work" satisfies OperationName);
    if (asking) requireValid(asking.op, validate(asking.op.input, ask).problems);
    client = connect(flags, io);
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const once = flags.has("once");
  /** Whether an ask has been answered: until then, no answer more likely means a wrong address than an outage. */
  let reached = false;
  while (!io.stop?.aborted) {
    let given: ReplyOf<"ask_for_work">;
    try {
      given = await client.call("ask_for_work", ask);
    } catch (e) {
      io.err(`ask: ${refusal(e)}`);
      if (once || !reached || !isPassing(e)) return 1;
      await sleep(ASK_LIMITS.retry_after_s * 1000, io.stop);
      continue;
    }
    reached = true;
    if (given.outcome === "task") {
      if (io.stop?.aborted) {
        // Stopped while the ask was waiting: do not start on what it brought.
        await giveBack(client, { organization, lease: given.lease.id, fence: given.lease.fence }, given.task, io);
        break;
      }
      const ok = await workOn(client, organization, given, command, run, io);
      if (once) return ok ? 0 : 1;
      continue;
    }
    io.err(`no task: ${given.reason}`);
    if (once) return 0;
    // Waiting for work already took wait_s; anything else, wait as told.
    if (given.reason !== "no_ready_work" || ask.wait_s === 0) await sleep(given.retry_after_s * 1000, io.stop);
  }
  return 0;
}
