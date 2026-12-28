// `todospace work -- <command>` (PLAN §8.4): the work loop (spec/src/worker.ts) for scripts and
// agents. It does each task by running the command, with the task in its environment and on its
// stdin, and reports what the exit code says (WORK_EXIT): done, decomposed into the parts the
// command printed, or failed. Stopped (Ctrl-C, or SIGTERM), it asks for no more, and gives back a task it
// was stopped in the middle of rather than failing it.
import { ASK_LIMITS, LONGEST, ORGANIZATION_FIELD, QUEUES_FIELD, WAIT_FIELD, WORKER_STOPPED, WORK_EXIT, characters, cut, explain, list, listenAt, parts, validate, worker, type Asks, type FailureClass, type InputOf, type OperationName, type Outcome, type TodospaceClient, type Work, type WorkerLog } from "@todospace/spec";
import { CONNECTION_FLAGS, CONNECTION_USAGE, ENV, commandOperation, connect, definedIn, refusal, requireValid } from "./call.ts";
import { bareFlag, flagName, parseFlags, textFlag } from "./flags.ts";
import { runnerOf, type Io, type Runner } from "./io.ts";

/** What the command learns of its task, beside the JSON on its stdin. */
const TASK_ENV = { task: "TODOSPACE_TASK", id: "TODOSPACE_TASK_ID", title: "TODOSPACE_TASK_TITLE" } as const;

export const WORK_USAGE = [
  "usage: todospace work [--organization <id>] [--capabilities a,b] [--queues a,b] [--wait-s <s>] [--once] [--result] -- <command> [args...]",
  `  and ${CONNECTION_USAGE.flags}`,
  `  The command gets its task as JSON on stdin and in $${TASK_ENV.task}, with $${TASK_ENV.id} and $${TASK_ENV.title}.`,
  `  Exit ${String(WORK_EXIT.done)}: done. Exit ${String(WORK_EXIT.decomposed)}: decomposed into the parts it printed, one per line ("[a] First", "Then after: a"); " !urgent" after a title keeps the task's deadline or urgency. Other: failed.`,
  `  --wait-s  How long each ask waits for work to become ready (default ${String(ASK_LIMITS.max_wait_s)}).`,
  "  --once  Work at most one task, then stop.",
  `  --result  What the command prints when it exits ${String(WORK_EXIT.done)} is the task's result, which goes with every task that waits for it. For a task that asks something, that is its answer: one of its choices alone, or another in words.`,
  `  $${ENV.wakeToken}  A SubEtha token that may subscribe to the organization's wake topic: with nothing to do, sleep until woken there. $${ENV.wakeUrl} names another SubEtha.`,
  ...CONNECTION_USAGE.lines,
];

/** The flags `todospace work` takes, as fields: what it asks with, --once, and whom it calls. */
const WORK_FLAGS = [ORGANIZATION_FIELD, "capabilities", QUEUES_FIELD, WAIT_FIELD, "once", "result", ...CONNECTION_FLAGS];

const failedWith = (detail: string): Outcome => ({ outcome: "failed", failure: { class: "other" satisfies FailureClass, detail } });

/** What the command's exit says to report; asks, for a command whose output is the task's result: what the task asks. */
export function outcomeOf(code: number | null, stdout: string, asks?: Asks | null): Outcome {
  if (code === WORK_EXIT.done) {
    const said = asks === undefined ? "" : stdout.trim();
    if (said !== "") return { outcome: "done", result: asks?.choices?.includes(said) ? { choice: said } : { text: cut(said, LONGEST.notes) } };
    return asks ? failedWith(`exited ${String(code)}, but printed no answer to what the task asks`) : { outcome: "done" };
  }
  if (code === WORK_EXIT.decomposed) {
    const found = parts(stdout);
    return found.length > 0 ? { outcome: "decomposed", parts: found } : failedWith(`exited ${String(code)} to decompose, but printed no parts`);
  }
  return failedWith(code === null ? "stopped by a signal" : `exited ${String(code)}`);
}

/** What spawn says when the environment is at fault, not the command: a NUL in a variable, or one too long. Only the task's varies. */
const UNFIT = ["ERR_INVALID_ARG_VALUE", "E2BIG"];

/** Do a task by running the command. telling: whether what it prints is the result. */
const running = (command: readonly string[], telling: boolean, run: Runner, io: Io, stop: AbortSignal | undefined): Work => async (task, signal) => {
  const json = JSON.stringify(task);
  const env = { ...definedIn(io.env ?? {}), [TASK_ENV.task]: json, [TASK_ENV.id]: task.id, [TASK_ENV.title]: task.title };
  let result: Awaited<ReturnType<Runner>>;
  try {
    result = await run(command, env, json, signal);
  } catch (e) {
    io.err(explain(e));
    // Given back, such a task would be ready at once, to stop the next worker too.
    if (e instanceof Error && "code" in e && UNFIT.some((code) => code === e.code)) return failedWith(`its command could not be given the task: ${explain(e)}`);
    // The command never ran: someone else may be able to do the task, and it would not run next time.
    return { give_back: "the worker could not run its command", stop: true };
  }
  const outcome = outcomeOf(result.code, result.stdout, telling ? task.asks : undefined);
  if (outcome.outcome === "done" && characters(result.stdout.trim()) > LONGEST.notes && telling) io.err(`${task.id}: its result is cut to ${String(LONGEST.notes)} characters: print a link to a longer one`);
  return stop?.aborted && outcome.outcome === "failed" ? { give_back: WORKER_STOPPED } : outcome;
};

const asking: OperationName = "ask_for_work";

const logTo = (io: Io): WorkerLog => ({
  started: (task) => io.err(`working on ${task.id}: ${task.title}`),
  reported: (task, reply) => io.err(`${task.id}: ${reply.outcome}${reply.outcome === "decomposed" ? ` into ${reply.parts.join(", ")}` : ""}`),
  gaveBack: (task) => io.err(`gave ${task.id} back`),
  lostLease: (task) => io.err(`lost the lease on ${task.id}: it was not reported`),
  nothingReady: (reason) => io.err(`no task: ${reason}`),
  cannotSleep: (e) => io.err(`asking again and again instead: ${explain(e)}`),
  callFailed: (operation, e, task) => io.err(`${operation}${task ? ` ${task.id}` : ""}: ${refusal(e)}`),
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
  const run = runnerOf(io);
  let how: Omit<InputOf<"ask_for_work">, "organization">;
  let once: boolean;
  let telling: boolean;
  let client: TodospaceClient;
  try {
    const capabilities = textFlag(flags, "capabilities");
    const queues = textFlag(flags, QUEUES_FIELD);
    how = {
      wait_s: Number(textFlag(flags, WAIT_FIELD) ?? ASK_LIMITS.max_wait_s),
      ...(capabilities === undefined ? {} : { status: { capabilities: list(capabilities) } }),
      ...(queues === undefined ? {} : { queues: list(queues) }),
    };
    once = bareFlag(flags, "once");
    telling = bareFlag(flags, "result");
    const { op } = commandOperation(asking) ?? {};
    if (op) requireValid(op, validate(op.input, { organization, ...how }).problems);
    client = connect(flags, io);
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const stop = io.stop?.();
  const token = io.env?.[ENV.wakeToken];
  const origin = io.env?.[ENV.wakeUrl];
  const sleep = token ? { sleep: listenAt({ token, ...(io.fetch ? { fetch: io.fetch } : {}), ...(origin ? { origin } : {}) }) } : {};
  try {
    return (await worker({ client, organization, ask: how, once, log: logTo(io), ...sleep, ...(stop ? { stop } : {}) }, running(command, telling, run, io, stop))) ? 0 : 1;
  } catch (e) {
    io.err(`${asking}: ${refusal(e)}`);
    return 1;
  }
}
