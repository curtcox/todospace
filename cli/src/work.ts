// `todospace work -- <command>` (PLAN §8.4): the work loop (spec/src/worker.ts) for scripts and
// agents. It does each task by running the command, with the task in its environment and on its
// stdin, and reports what the exit code says (WORK_EXIT): done, decomposed into the parts the
// command printed, or failed. Stopped (Ctrl-C), it asks for no more, and gives back a task it
// was stopped in the middle of rather than failing it.
import { ASK_LIMITS, ORGANIZATION_FIELD, QUEUES_FIELD, WAIT_FIELD, WORKER_STOPPED, WORK_EXIT, explain, list, parts, validate, worker, type FailureClass, type InputOf, type OperationName, type Outcome, type TodospaceClient, type Work, type WorkerLog } from "@todospace/spec";
import { CONNECTION_FLAGS, CONNECTION_USAGE, ENV, commandOperation, connect, definedIn, refusal, requireValid } from "./call.ts";
import { flagName, parseFlags } from "./flags.ts";
import type { Io, Runner } from "./io.ts";

/** What the command learns of its task, beside the JSON on its stdin. */
const TASK_ENV = { task: "TODOSPACE_TASK", id: "TODOSPACE_TASK_ID", title: "TODOSPACE_TASK_TITLE" } as const;

export const WORK_USAGE = [
  "usage: todospace work [--organization <id>] [--capabilities a,b] [--queues a,b] [--wait-s <s>] [--once] -- <command> [args...]",
  `  and ${CONNECTION_USAGE.flags}`,
  `  The command gets its task as JSON on stdin and in $${TASK_ENV.task}, with $${TASK_ENV.id} and $${TASK_ENV.title}.`,
  `  Exit ${String(WORK_EXIT.done)}: done. Exit ${String(WORK_EXIT.decomposed)}: decomposed into the parts it printed, one per line ("[a] First", "Then after: a"). Other: failed.`,
  `  --wait-s  How long each ask waits for work to become ready (default ${String(ASK_LIMITS.max_wait_s)}).`,
  "  --once  Work at most one task, then stop.",
  ...CONNECTION_USAGE.lines,
];

/** The flags `todospace work` takes, as fields: what it asks with, --once, and whom it calls. */
const WORK_FLAGS = [ORGANIZATION_FIELD, "capabilities", QUEUES_FIELD, WAIT_FIELD, "once", ...CONNECTION_FLAGS];

/** What the command's exit says to report. */
export function outcomeOf(code: number | null, stdout: string): Outcome {
  const failed = (detail: string): Outcome => ({ outcome: "failed", failure: { class: "other" satisfies FailureClass, detail } });
  if (code === WORK_EXIT.done) return { outcome: "done" };
  if (code === WORK_EXIT.decomposed) {
    const found = parts(stdout);
    return found.length > 0 ? { outcome: "decomposed", parts: found } : failed(`exited ${String(code)} to decompose, but printed no parts`);
  }
  return failed(code === null ? "stopped by a signal" : `exited ${String(code)}`);
}

/** Do a task by running the command. */
const running = (command: readonly string[], run: Runner, io: Io): Work => async (task, signal) => {
  const json = JSON.stringify(task);
  const env = { ...definedIn(io.env ?? {}), [TASK_ENV.task]: json, [TASK_ENV.id]: task.id, [TASK_ENV.title]: task.title };
  let result: Awaited<ReturnType<Runner>>;
  try {
    result = await run(command, env, json, signal);
  } catch (e) {
    // The command never ran: someone else may be able to do the task, and it would not run next time.
    io.err(explain(e));
    return { give_back: "the worker could not run its command", stop: true };
  }
  const outcome = outcomeOf(result.code, result.stdout);
  return io.stop?.aborted && outcome.outcome === "failed" ? { give_back: WORKER_STOPPED } : outcome;
};

const CALLS: Partial<Record<OperationName, string>> = { ask_for_work: "ask", report_done: "report" };

const logTo = (io: Io): WorkerLog => ({
  started: (task) => io.err(`working on ${task.id}: ${task.title}`),
  reported: (task, reply) => io.err(`${task.id}: ${reply.outcome}${reply.outcome === "decomposed" ? ` into ${reply.parts.join(", ")}` : ""}`),
  gaveBack: (task) => io.err(`gave ${task.id} back`),
  lostLease: (task) => io.err(`lost the lease on ${task.id}: it was not reported`),
  nothingReady: (reason) => io.err(`no task: ${reason}`),
  callFailed: (operation, e, task) => io.err(`${CALLS[operation] ?? operation}${task ? ` ${task.id}` : ""}: ${refusal(e)}`),
});

/** Run the loop (spec/src/worker.ts). Exit 0 when stopped or, with --once, when its one task was done or decomposed (or none was ready). */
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
  const { organization: _named, ...how } = ask;
  try {
    return (await worker({ client, organization, ask: how, once: flags.has("once"), log: logTo(io), ...(io.stop ? { stop: io.stop } : {}) }, running(command, run, io))) ? 0 : 1;
  } catch (e) {
    io.err(`ask: ${refusal(e)}`);
    return 1;
  }
}
