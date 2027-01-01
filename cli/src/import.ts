// `todospace import` (PLAN §8.9): the unfinished tasks of a Tasklines file in a checkout, reported to
// an organization. What the file leaves open is settled by --needs and by the command after --, or
// left out. Each task keeps an external reference, so importing again adds only new ones; it changes
// and closes nothing in todospace, and says where the two differ.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { EXTERNAL_REF, ORGANIZATION_FIELD, queueName, validate, type NewTaskInput, type ReplyOf, type TaskState, type TodospaceClient } from "@todospace/spec";
import { CONNECTION_FLAGS, CONNECTION_USAGE, ENV, connect, definedIn, refusal } from "./call.ts";
import { bareFlag, flagName, parseFlags, textFlag } from "./flags.ts";
import { runnerOf, type Io } from "./io.ts";
import { finishedIn, mapTasks, type MappedTask } from "./map.ts";
import { planOf, readPlan, type Plan } from "./plan.ts";
import { review, type Reviewed, type Reviewer } from "./review.ts";
import { SHARE_FLAGS, SHARE_USAGE, asShared, shareOf, stayingIn, type Share } from "./share.ts";
import { readTasklines, type TaskList } from "./tasklines.ts";

export const IMPORT_USAGE = [
  "usage: todospace import [TASKS.md] [--organization <id>] [--queue <queue>] [--tag <tag>] [--needs <who or task>=<a,b>] [--source <name>] [--only <tag>] [--no-notes] [--dry-run] [--json] [-- <command> [args...]]",
  "       todospace import --plan <plan.json>",
  `  and ${CONNECTION_USAGE.flags}`,
  "  Reports the unfinished tasks of a Tasklines file that todospace does not have yet. Importing again adds only new ones.",
  "  A task in progress, or in doubt, is left out, with what waits for it, unless the command after -- settles it: such as an AI",
  "  that runs in the checkout. It gets the questions as JSON on stdin, and prints its answers as JSON. Have it only read.",
  '  --needs    What an assignee or a task in doubt takes: "@ana=ops; ^deploy=ops,ts"',
  "  --queue    The queue for every task (default: the organization's default queue)",
  "  --tag      A tag to add to every task",
  "  --source   What to call this file, in each task's reference (default: the git remote and the file's path)",
  ...SHARE_USAGE,
  "  --dry-run  Send nothing. Print the plan as JSON, to read, change, and send with --plan",
  "  --plan     Send this plan as it is",
  "  --json     Print what came of each task as JSON",
  ...CONNECTION_USAGE.lines,
];

/** The file, when none is named. */
export const DEFAULT_FILE = "TASKS.md";
export const DRY_RUN = "dry_run";
/** What says how the file's tasks are read. */
const READING_FLAGS = ["queue", "tag", "needs", "source", ...SHARE_FLAGS];
/** What any command that reports a file's tasks takes. */
export const IMPORT_FLAGS: readonly string[] = [ORGANIZATION_FIELD, ...READING_FLAGS, DRY_RUN, ...CONNECTION_FLAGS];
const FLAGS = [...IMPORT_FLAGS, "plan", "json"];

/** The most tasks report_needed takes in a call, and what divides a list into calls of that many. */
const CALL_TASKS = 100;
const calls = <T>(tasks: readonly T[]): T[][] => Array.from({ length: Math.ceil(tasks.length / CALL_TASKS) }, (_, i) => tasks.slice(i * CALL_TASKS, (i + 1) * CALL_TASKS));

type Made = ReplyOf<"report_needed">["created"][number];
type Flags = ReturnType<typeof parseFlags>["flags"];
export type Sent = Made & { ref: string };

export const today = (): string => new Date().toISOString().slice(0, 10);

/** Run a git command in a folder: its output, or null when it fails. */
async function git(io: Io, dir: string, ...args: string[]): Promise<string | null> {
  const r = await runnerOf(io)(["git", "-C", dir, ...args], definedIn(io.env ?? {}), "", new AbortController().signal, { quiet: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

/** A git remote as host/owner/repository, however it is written, without credentials. Null for a folder or anything else. */
export function repositoryOf(remote: string): string | null {
  const m = /^(?:[a-z+]+:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/|(?:[^/@:]+@)?([^/:]{2,}):(?!\/\/))(.+)$/i.exec(remote.trim());
  const [host, path] = [m?.[1] ?? m?.[2], m?.[3]?.split("/").filter((x) => x !== "").join("/").replace(/\.git$/, "")];
  return host && path ? `${host.toLowerCase()}/${path}` : null;
}

/** What to call the file: its repository and its path there. */
async function sourceOf(io: Io, file: string, top: string | null): Promise<string> {
  const remote = top === null ? null : await git(io, top, "config", "--get", "remote.origin.url");
  const repository = remote === null ? null : repositoryOf(remote);
  if (top === null || repository === null) throw new Error("there is no git remote to name the file by: name it with --source");
  return `${repository} ${relative(top, realpathSync(file)).split(sep).join("/")}`;
}

/** What --needs says: capabilities for an assignee (@name) or a task (its ref). */
function settledNeeds(text: string | undefined): ReadonlyMap<string, string[]> {
  return new Map(
    (text ?? "").split(";").filter((x) => x.trim() !== "").map((x) => {
      const at = x.lastIndexOf("=");
      const [who, names] = [x.slice(0, at).trim(), x.slice(at + 1).split(",").map((n) => n.trim().toLowerCase()).filter((n) => n !== "")];
      if (at < 1 || names.length === 0) throw new Error(`--needs takes "@name=a,b; ^task=c", not ${x.trim()}`);
      return [who, names];
    }),
  );
}

/** Use what --needs says of the tasks whose needs are in doubt. Refuses a name that settles nothing. */
export function settleNeeds(mapped: readonly MappedTask[], said: ReadonlyMap<string, string[]>): MappedTask[] {
  const used = new Set<string>();
  const settled = mapped.map((t) => {
    const q = t.questions.find((x) => x.kind === "needs");
    if (q === undefined) return t;
    const own = said.get(t.ref);
    const whose = own === undefined ? q.assignees.map((a) => `@${a}`) : [t.ref];
    if (whose.length === 0 || whose.some((w) => !said.has(w))) return t;
    for (const w of whose) used.add(w);
    const names = [...new Set(whose.flatMap((w) => said.get(w) ?? []))].filter((n) => !(t.task.needs ?? []).includes(n));
    return { ...t, task: { ...t.task, needs: [...(t.task.needs ?? []), ...names] }, added: names.map((name) => ({ name, because: "--needs says so" })), questions: t.questions.filter((x) => x !== q) };
  });
  const unused = [...said.keys()].filter((k) => !used.has(k));
  if (unused.length > 0) throw new Error(`--needs: no task in doubt is, or is only for, ${unused.join(" or ")}`);
  return settled;
}

/** The second pass's command, run here in the checkout, and its evidence looked up there. */
function reviewerFrom(io: Io, command: readonly string[], dir: string, top: string | null): Reviewer {
  const root = realpathSync(top ?? dir);
  return {
    ask: async (questions) => {
      const { code, stdout } = await runnerOf(io)(command, definedIn(io.env ?? {}), questions, new AbortController().signal, { quiet: true });
      if (code !== 0) throw new Error(`the review command failed (exit ${String(code)}): nothing was imported`);
      return stdout;
    },
    exists: async ({ kind, ref }) => {
      if (kind === "commit") return /^[0-9a-f]{7,64}$/i.test(ref) && (await git(io, root, "cat-file", "-e", `${ref}^{commit}`)) !== null;
      const path = resolve(root, ref);
      return existsSync(path) && (realpathSync(path) + sep).startsWith(root + sep);
    },
  };
}

/** Where a file is, and what its tasks' references call it. */
export interface Place {
  dir: string;
  top: string | null;
  source: string;
}
export async function placeOf(io: Io, file: string, flags: Flags): Promise<Place> {
  const dir = dirname(resolve(file));
  const top = await git(io, dir, "rev-parse", "--show-toplevel");
  return { dir, top, source: textFlag(flags, "source") ?? (await sourceOf(io, file, top)) };
}

/** What --queue and --tag add to each task, --needs settles, and --no-notes keeps back. Throws for one that can't be. */
export function settledBy(flags: Flags): (mapped: readonly MappedTask[]) => MappedTask[] {
  const said = settledNeeds(textFlag(flags, "needs"));
  const extra: Partial<NewTaskInput> = {};
  const queue = textFlag(flags, "queue");
  if (queue !== undefined) {
    if (validate(queueName(), queue).problems.length > 0) throw new Error(`--queue: ${queue} is not a queue's name`);
    extra.queue = queue;
  }
  const tag = textFlag(flags, "tag");
  const share = shareOf(flags);
  return (mapped) => settleNeeds(mapped, said).map((t) => asShared(t, share)).map((t) => ({ ...t, task: { ...t.task, ...extra, ...(tag === undefined ? {} : { tags: [...new Set([...(t.task.tags ?? []), tag])] }) } }));
}

/** Read a file, telling of what is odd in it. */
export function readFile(io: Io, file: string, text: string): TaskList {
  const list = readTasklines(text, today());
  for (const w of list.warnings) io.err(`${file}:${String(w.line)}: warning: ${w.message}`);
  return list;
}

/** Why a task that --only names stays in the file. */
export const staysText = ({ ref, waits_for }: NonNullable<Plan["stays"]>[number]): string => `${ref}: stays in the file with what it waits for: ${waits_for.join(", ")}`;

/** The plan for the tasks, once the command, if there is one, has settled what it can. */
export async function planFrom(io: Io, mapped: MappedTask[], list: TaskList, { dir, top, source }: Place, command: readonly string[], share: Share): Promise<Plan> {
  const staying = stayingIn(list, share);
  // Nothing is asked about one that stays.
  const asked = mapped.map((m) => (staying.has(m.ref) ? { ...m, questions: [] } : m));
  const reviewed: Reviewed = command.length > 0 ? await review(asked, list, reviewerFrom(io, command, dir, top)) : { tasks: asked, finished: [], unsettled: new Map() };
  return planOf(reviewed, list, source, finishedIn(list), { share, staying });
}

/** Read the file and settle what can be: the plan for it. */
async function planFor(io: Io, file: string, flags: Flags, command: readonly string[]): Promise<Plan> {
  const settle = settledBy(flags);
  const list = readFile(io, file, readFileSync(file, "utf8"));
  const place = await placeOf(io, file, flags);
  return await planFrom(io, settle(mapTasks(list, place.source)), list, place, command, shareOf(flags));
}

/** Report tasks, prerequisites first, telling of each as its call is answered. known: the ids of others they may wait for, by ref. */
export async function send(client: TodospaceClient, organization: string, planned: Plan["send"], tell: (made: Sent, title: string) => void, known: ReadonlyMap<string, string> = new Map()): Promise<void> {
  const ids = new Map(known);
  for (const batch of calls(planned)) {
    const keys = new Map(batch.map((t, i) => [t.ref, `t${String(i)}`]));
    const tasks = batch.map((t) => {
      const after = t.after.flatMap((a) => keys.get(a) ?? ids.get(a) ?? []);
      return { ...t.task, key: keys.get(t.ref) ?? "", ...(after.length > 0 ? { after } : {}) };
    });
    const { created } = await client.call("report_needed", { organization, tasks });
    batch.forEach((t, i) => {
      const made = created[i];
      if (made === undefined) throw new Error(`the reply leaves out ${t.ref}`);
      ids.set(t.ref, made.id);
      tell({ ...made, ref: t.ref }, t.task.title);
    });
  }
}

/** The tasks the file says are finished that todospace has unfinished. A dry run asks, so nothing is reported. */
async function stillOpen(client: TodospaceClient, organization: string, { closed, source }: Plan): Promise<Sent[]> {
  const ended: readonly TaskState[] = ["done", "cancelled"];
  const found: Sent[] = [];
  // A reference todospace would not take was never imported.
  for (const batch of calls(closed.filter(({ ref }) => validate(EXTERNAL_REF, { source, id: ref }).problems.length === 0))) {
    const { created } = await client.call("report_needed", { organization, tasks: batch.map(({ ref }) => ({ title: "Finished in the file", external: { source, id: ref } })) }, { dryRun: true });
    created.forEach((made, n) => {
      const ref = batch[n]?.ref;
      if (ref !== undefined && made.existing && !ended.includes(made.state)) found.push({ ...made, ref });
    });
  }
  return found;
}

/** Run the import. Exit 0 when the plan was printed or sent whole, 1 when it could not be, 2 for bad flags. */
export async function importCommand(argv: readonly string[], io: Io): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const [file, stray] = positional;
  const unknown = [...flags.keys()].filter((f) => !FLAGS.includes(f)).map((f) => `--${flagName(f)}`)[0] ?? stray;
  if (unknown !== undefined) {
    io.err(`import does not take ${unknown}: see todospace help import`);
    return 2;
  }
  let dryRun: boolean;
  let json: boolean;
  let planFile: string | undefined;
  let target: { client: TodospaceClient; organization: string } | null = null;
  try {
    [dryRun, json, planFile] = [bareFlag(flags, DRY_RUN), bareFlag(flags, "json"), textFlag(flags, "plan")];
    const beside = [...READING_FLAGS.filter((f) => flags.has(f)).map((f) => `--${flagName(f)}`), ...(file === undefined ? [] : [file]), ...command];
    if (planFile !== undefined && beside.length > 0) throw new Error(`--plan sends a plan as it is, without ${beside.join(" ")}`);
    if (!dryRun) {
      const organization = textFlag(flags, ORGANIZATION_FIELD) ?? io.env?.[ENV.organization] ?? "";
      if (organization === "") throw new Error(`Name the organization with --organization or $${ENV.organization}.`);
      target = { client: connect(flags, io), organization };
    }
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 2;
  }

  const plan = planFile === undefined ? await planFor(io, file ?? DEFAULT_FILE, flags, command) : readPlan(readFileSync(planFile, "utf8"));
  io.err(`from ${plan.source}`);
  for (const t of plan.send) for (const n of t.notes) io.err(`${t.ref}: ${n}`);
  for (const f of plan.finished) io.err(`${f.ref}: finished, so not imported: ${f.notes} (${f.evidence.map((e) => `${e.kind} ${e.ref}`).join(", ")})`);
  for (const t of plan.stays ?? []) io.err(staysText(t));
  for (const t of plan.left_out) io.err(`${t.ref}: left out: ${t.why.join("; ")}`);
  if (target === null) {
    io.out(JSON.stringify(plan, null, 2));
    io.err(`${String(plan.send.length)} to send, ${String(plan.left_out.length)} left out. Nothing was sent.`);
    return 0;
  }

  const { client, organization } = target;
  const sent: Sent[] = [];
  try {
    await send(client, organization, plan.send, (made, title) => {
      sent.push(made);
      const repeat = made.possible_duplicate_of === null ? "" : `, which may repeat ${made.possible_duplicate_of}`;
      if (!json) io.out(made.existing ? `${made.ref}: already there as ${made.id}, ${made.state}` : `${made.ref}: created ${made.id}${repeat}: ${title}`);
    });
    const open = await stillOpen(client, organization, plan);
    if (json) io.out(JSON.stringify({ source: plan.source, tasks: sent, finished: plan.finished, left_out: plan.left_out.map(({ ref, why }) => ({ ref, why })), finished_in_file_only: open.map(({ ref, id, state }) => ({ ref, id, state })) }, null, 2));
    for (const t of open) io.err(`${t.ref}: finished in ${basename(plan.source)}, but ${t.id} is ${t.state}: it was not closed`);
  } catch (e) {
    io.err(refusal(e));
    io.err(`${String(sent.length)} of ${String(plan.send.length)} tasks were sent. Import again to send the rest: those already there are not added twice.`);
    return 1;
  }
  const added = sent.filter((x) => !x.existing).length;
  io.err(`${String(added)} created, ${String(sent.length - added)} already there, ${String(plan.left_out.length)} left out.`);
  return 0;
}
