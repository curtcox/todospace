// `todospace sync` (PLAN §8.9): a Tasklines file and an organization kept in step. What changed on one
// side since they last agreed (agreed.ts) goes to the other; what changed on both is left, and told
// of, unless --prefer says whose word to take (merge.ts). New tasks in the file are reported as an import
// reports them; new parts of the file's tasks, and with --queue or --tag the tasks there, are added to it.
import { existsSync, readFileSync } from "node:fs";
import { LONGEST, ORGANIZATION_FIELD, cut, type TaskDetail } from "@todospace/spec";
import { agreedOn, agreedText, readAgreed, recordOf, replaceFile, type Agreed, type Link, type Said } from "./agreed.ts";
import { CONNECTION_USAGE, ENV, connect, refusal } from "./call.ts";
import { addTask, nameTask, setStatus } from "./edit.ts";
import { BadFlags, bareFlag, flagName, parseFlags, textFlag } from "./flags.ts";
import { DEFAULT_FILE, DRY_RUN, IMPORT_FLAGS, placeOf, planFrom, readFile, send, settledBy, staysText, today, type Place } from "./import.ts";
import type { Io } from "./io.ts";
import { isFinished, mapTasks, refsIn, saidDone, waitsIn, type MappedTask } from "./map.ts";
import { SIDES, type Side } from "./merge.ts";
import { SHARE_USAGE, idIn, keepShare, shareOf, stayingIn, type Share } from "./share.ts";
import { Sides } from "./sides.ts";
import { bringIntoStep, saidOf, type Around, type Outcome } from "./sync-task.ts";
import { readTasklines, type ListedTask, type TaskList } from "./tasklines.ts";
import { termsOfNew, termsOfTask, type Terms } from "./terms.ts";
import { statusOf, taskThere, unfinishedTasks, type Organization, type Status } from "./there.ts";

export const SYNC_USAGE = [
  "usage: todospace sync [TASKS.md] [--organization <id>] [--queue <queue>] [--tag <tag>] [--prefer file|todospace] [--needs <who or task>=<a,b>] [--source <name>] [--only <tag>] [--no-notes] [--dry-run] [-- <command> [args...]]",
  `  and ${CONNECTION_USAGE.flags}`,
  "  Keeps a Tasklines file and an organization's tasks in step: what changed on one side goes to the other.",
  "  New tasks in the file are reported, as todospace import does, with the same --needs, --source and command after --.",
  "  What they last agreed on is kept in <file>.sync.json: commit it with the file.",
  "  --queue, --tag  The queue, or tag, for the file's new tasks; and the unfinished tasks there with it are added to the file",
  ...SHARE_USAGE,
  "  --prefer   Whose word to take where both changed the same thing (default: neither. It is told of, and left)",
  "  --dry-run  Change nothing, and say what would be",
  "  Exit 1 when something is left to settle.",
  ...CONNECTION_USAGE.lines,
];

const FLAGS = [...IMPORT_FLAGS, "prefer"];

/** A file's text, read for a sync. */
interface Reading {
  list: TaskList;
  tasks: ReadonlyMap<string, ListedTask>;
  mapped: MappedTask[];
  /** What the file says of each unfinished task. */
  terms: ReadonlyMap<string, Terms>;
  /** The refs of those that stay in the file. */
  staying: ReadonlySet<string>;
}
function readingOf(list: TaskList, source: string, share: Share): Reading {
  const refs = refsIn(list);
  const mapped = mapTasks(list, source);
  const waits = waitsIn(list);
  // Not what an assignee stands for, which the import works out.
  const asWritten = ({ task, added }: MappedTask) => ({ ...task, needs: (task.needs ?? []).filter((n) => !added.some((a) => a.name === n)) });
  return { list, tasks: new Map(list.tasks.map((t) => [refs.get(t.id) ?? t.id, t])), mapped, terms: new Map(mapped.map((m) => [m.ref, termsOfNew(asWritten(m), waits.get(m.ref) ?? [])])), staying: stayingIn(list, share) };
}

/** An ^id for a task that has none, from its title. */
function keyFor(title: string, used: ReadonlySet<string>): string {
  const words = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s-]/g, "").split(/[\s-]+/).filter((w) => w !== "");
  const base = words.slice(0, 4).join("-").replace(/^[^a-z]+/, "") || "unnamed";
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base}-${String(n)}`;
  return key;
}

/** How the flags say to sync. */
interface How {
  queue: string | undefined;
  tag: string | undefined;
  prefer: Side | undefined;
  dryRun: boolean;
  settle: ReturnType<typeof settledBy>;
  command: readonly string[];
  share: Share;
}

/** A task to be told it is done, or cancelled. */
interface Finishing {
  ref: string;
  task: TaskDetail;
  /** What the file's notes say came of it. */
  said: string | undefined;
  outcome: Outcome;
  status: NonNullable<Outcome["finish"]>;
}

class Sync {
  readonly #io: Io;
  readonly #org: Organization;
  readonly #place: Place;
  readonly #how: How;
  readonly #sides: Sides;
  readonly agreed: Agreed;
  /** The file's tasks that were not reported. */
  #unsent: ReadonlySet<string> = new Set();
  /** Those of them that wait for one that stays in the file. */
  #held: readonly string[] = [];

  constructor(io: Io, org: Organization, place: Place, how: How, agreed: Agreed, sides: Sides) {
    this.#io = io;
    this.#org = org;
    this.#place = place;
    this.#how = how;
    this.agreed = agreed;
    this.#sides = sides;
  }

  async run(): Promise<void> {
    const had = this.#name(readFile(this.#io, this.#place.source, this.#sides.text));
    let again = await this.#pass(had);
    // What a dry run did not do there, another pass would take for a change.
    for (let n = 0; again && !this.#how.dryRun && n < 5; n++) {
      this.#sides.passAgain();
      again = await this.#pass(null);
    }
  }

  /** Give each unfinished task that has none, and goes over, an ^id, which it keeps when it is renamed or moved. Answers the refs they had. */
  #name(list: TaskList): ReadonlyMap<string, string> {
    const refs = refsIn(list);
    const used = new Set(list.tasks.flatMap((t) => t.key ?? []));
    const had = new Map<string, string>();
    const staying = stayingIn(list, this.#how.share);
    for (const t of list.tasks) {
      if (t.key !== null || isFinished(t)) continue;
      const was = refs.get(t.id) ?? t.id;
      if (staying.has(was)) continue;
      const key = keyFor(t.title, used);
      // What it is part of may have been named since.
      const now = refsIn(readTasklines(this.#sides.text, today())).get(t.id) ?? was;
      if (!this.#sides.write(was, `named ^${key}`, (text) => nameTask(text, now, key))) continue;
      used.add(key);
      had.set(`^${key}`, was);
      const link = this.agreed.tasks[was];
      if (link === undefined) continue;
      this.#forget(was);
      this.agreed.tasks[`^${key}`] = link;
    }
    return had;
  }

  #forget(ref: string): void {
    this.agreed.tasks = Object.fromEntries(Object.entries(this.agreed.tasks).filter(([r]) => r !== ref));
  }

  /** The task, or where it repeats and is done, the one reported after it, and so on. */
  async #latest(task: TaskDetail): Promise<TaskDetail> {
    const next = task.state === "done" && task.next !== null ? await taskThere(this.#org, task.next) : null;
    return next === null ? task : await this.#latest(next);
  }

  /** The id of an unlinked task todospace already has: one the file named after it, or one with its reference. */
  async #known(mapped: MappedTask | undefined, ref: string, was: string | undefined, byReference: ReadonlyMap<string, string>): Promise<string | undefined> {
    const own = idIn(ref);
    if (own !== undefined) return (await taskThere(this.#org, own))?.id;
    const found = byReference.get(ref) ?? (was === undefined ? undefined : byReference.get(was));
    if (found !== undefined || was === undefined || mapped === undefined) return found;
    // Perhaps imported by its title, and finished: a dry run says, and adds nothing.
    const { client, organization } = this.#org;
    const { created } = await client.call("report_needed", { organization, tasks: [{ ...mapped.task, external: { source: this.#place.source, id: was } }] }, { dryRun: true });
    return created[0]?.existing ? created[0].id : undefined;
  }

  /** Report what is new in the file, adding the ids given to ids. Answers the refs reported. */
  async #report(now: Reading, settled: readonly MappedTask[], ids: Map<string, string>): Promise<ReadonlySet<string>> {
    const sides = this.#sides;
    // What is linked is settled, whatever the file leaves open about it.
    const plan = await planFrom(this.#io, settled.map((m) => (ids.has(m.ref) ? { ...m, questions: [] } : m)), now.list, this.#place, this.#how.command, this.#how.share);
    const unsent = plan.left_out.filter((t) => !ids.has(t.ref));
    this.#unsent = new Set(unsent.map((t) => t.ref));
    const stays = (plan.stays ?? []).filter((t) => !ids.has(t.ref));
    this.#held = stays.map((t) => t.ref);
    // As was asked, so nothing is left to settle.
    for (const t of stays) this.#io.err(staysText(t));
    for (const t of unsent) sides.leave(t.ref, `not reported: ${t.why.join("; ")}`);
    for (const f of plan.finished) sides.leave(f.ref, `the review found it finished, so tick it: ${f.notes}`);
    sides.keepLeft();
    const fresh = plan.send.filter((t) => !ids.has(t.ref));
    for (const t of fresh) for (const n of t.notes) this.#io.err(`${t.ref}: ${n}`);
    const sent = new Set<string>();
    if (this.#how.dryRun) {
      for (const t of fresh) sides.did(t.ref, "todospace", `reported “${t.task.title}”`);
      return sent;
    }
    await send(this.#org.client, this.#org.organization, fresh, (made, title) => {
      ids.set(made.ref, made.id);
      if (made.existing) return;
      sent.add(made.ref);
      const line = now.tasks.get(made.ref);
      const task = fresh.find((t) => t.ref === made.ref);
      // As the file has it, and as it was sent; one the review added is not in the file.
      if (line && task) this.agreed.tasks[made.ref] = { task: made.id, file: this.#said(line.status, now.terms.get(made.ref)), there: this.#said("open", termsOfNew(task.task, task.after)) };
      sides.did(made.ref, "todospace", `reported “${title}”${made.possible_duplicate_of === null ? "" : `, which may repeat ${made.possible_duplicate_of},`}`);
    }, ids);
    return sent;
  }

  /** What is agreed of a task just reported: nothing of its notes, if they stay. */
  #said(status: Status, terms: Terms | undefined): Said {
    return agreedOn(undefined, saidOf(status, terms), new Set(this.#how.share.notes ? [] : ["body"]));
  }

  /** Bring everything into step once. had: what the tasks named just now were called, on the first pass, which also reports new ones. Answers whether another pass has more to do. */
  async #pass(had: ReadonlyMap<string, string> | null): Promise<boolean> {
    const { source } = this.#place;
    const now = readingOf(readTasklines(this.#sides.text, today()), source, this.#how.share);
    const there = await unfinishedTasks(this.#org);
    const byReference = new Map([...there.values()].flatMap((t) => (t.external?.source === source ? [[t.external.id, t.id] as const] : [])));

    const settled = this.#how.settle(now.mapped);
    const asSent = new Map(settled.map((m) => [m.ref, m]));
    const links = new Map(Object.entries(this.agreed.tasks));
    const ids = new Map([...links].map(([ref, { task }]) => [ref, task]));
    for (const ref of now.tasks.keys()) {
      if (ids.has(ref)) continue;
      // One that stays is not asked about.
      const id = now.staying.has(ref) ? byReference.get(ref) : await this.#known(asSent.get(ref), ref, had?.get(ref), byReference);
      if (id !== undefined) ids.set(ref, id);
    }
    const sent = had === null ? new Set<string>() : await this.#report(now, settled, ids);

    const refs = new Map([...ids].map(([ref, id]) => [id, ref]));
    // What is finished is waited for no longer.
    const staying = new Set([...[...now.staying].filter((ref) => !isFinished(now.tasks.get(ref) ?? { status: "open" })), ...this.#held]);
    const around: Around = { org: this.#org, sides: this.#sides, prefer: this.#how.prefer, source, ids, refs, unsent: this.#unsent, staying, notes: this.#how.share.notes };
    const outcomes = new Map<string, Outcome>();
    try {
      const finishing: Finishing[] = [];
      for (const [ref, id] of ids) {
        if (sent.has(ref)) continue;
        const line = now.tasks.get(ref);
        const link = links.get(ref);
        if (line === undefined) {
          // One from a review was never in the file.
          if (link !== undefined) await this.#gone(ref, link, there.get(id));
          continue;
        }
        if (now.staying.has(ref)) {
          if (there.has(id)) this.#sides.leave(ref, `has no #${this.#how.share.only ?? ""} in the file, but ${id} is unfinished in todospace: cancel it there, or tag it`);
          continue;
        }
        const task = there.get(id) ?? (await this.#finishedThere(ref, id, line, link));
        if (task === null) continue;
        ids.set(ref, task.id);
        refs.set(task.id, ref);
        const outcome = await bringIntoStep({ ref, task, line, link, written: now.terms.get(ref), sent: asSent.get(ref)?.task }, around);
        outcomes.set(ref, outcome);
        this.agreed.tasks[ref] = { task: task.id, file: link?.file ?? {}, there: outcome.there };
        if (outcome.finish !== null) finishing.push({ ref, task, said: this.#how.share.notes ? saidDone(line.notes) : undefined, outcome, status: outcome.finish });
      }
      await this.#finish(finishing);
      this.#pull(there, refs, outcomes);
    } finally {
      this.#agreeFile(outcomes);
    }
    return [...outcomes.values()].some((o) => o.again);
  }

  /** What the file now says of the tasks brought into step is agreed, but for what is still open. */
  #agreeFile(outcomes: ReadonlyMap<string, Outcome>): void {
    const now = readingOf(readTasklines(this.#sides.text, today()), this.#place.source, this.#how.share);
    for (const [ref, { open, compared }] of outcomes) {
      const [link, line] = [this.agreed.tasks[ref], now.tasks.get(ref)];
      if (link && line) link.file = agreedOn(link.file, saidOf(line.status, compared ? now.terms.get(ref) : undefined), open);
    }
  }

  /** A linked task whose line is gone from the file. */
  async #gone(ref: string, link: Link, unfinished: TaskDetail | undefined): Promise<void> {
    if (unfinished === undefined && isFinished({ status: link.there.status ?? "open" })) {
      this.#forget(ref);
      return;
    }
    const task = unfinished ?? (await taskThere(this.#org, link.task));
    if (task !== null && !isFinished({ status: statusOf(task) })) this.#sides.leave(ref, `gone from the file, but ${link.task} is unfinished in todospace: cancel it there, or put it back`);
  }

  /** A task that is not among the unfinished, or the one that repeats it. Null when there is nothing to do about it. */
  async #finishedThere(ref: string, id: string, line: ListedTask, link: Link | undefined): Promise<TaskDetail | null> {
    // Finished on both sides, as it was; but one that repeats is to be opened again.
    const repeats = line.status === "done" && line.recurrence !== null;
    if (link !== undefined && isFinished({ status: link.there.status ?? "open" }) && line.status === link.file.status && !repeats) return null;
    const found = await taskThere(this.#org, id);
    if (found !== null) return await this.#latest(found);
    this.#sides.leave(ref, `todospace has no task ${id}`);
    return null;
  }

  /** Finish in todospace what the file has finished: again and again, since one may wait for another. */
  async #finish(finishing: readonly Finishing[]): Promise<void> {
    const { client, organization } = this.#org;
    const why = `Marked so in ${this.#place.source}`;
    const tell = ({ ref, task, said, status }: Finishing, quiet: boolean) => {
      const call = { organization, task: task.id };
      // Only an answer: what else the file says stays in it, as its other notes do.
      const answer = task.asks === null || said === undefined ? {} : { result: task.asks.choices?.includes(said) ? { choice: said } : { text: cut(said, LONGEST.notes) } };
      return this.#sides.push(ref, status, () => (status === "done" ? client.call("finish_task", { ...call, ...answer, notes: why }) : client.call("cancel_task", { ...call, reason: why })), { quiet });
    };
    // Perhaps with one before it.
    const already = async ({ task, status }: Finishing) => !this.#how.dryRun && statusOf((await taskThere(this.#org, task.id)) ?? task) === status;
    let left = [...finishing];
    for (let before = -1; before !== left.length; ) {
      before = left.length;
      const refused: Finishing[] = [];
      for (const f of left) {
        if (!(await tell(f, true)) && !(await already(f))) {
          refused.push(f);
          continue;
        }
        f.outcome.open.delete("status");
        // It may have finished others with it, or have one after it.
        f.outcome.again = true;
        const link = this.agreed.tasks[f.ref];
        if (link) link.there = { ...link.there, status: f.status };
      }
      left = refused;
    }
    // Asked once more, to say why not.
    for (const f of left) await tell(f, false);
  }

  /** Add to the file the parts todospace has of its tasks, and what --queue or --tag names. */
  #pull(there: ReadonlyMap<string, TaskDetail>, refs: Map<string, string>, outcomes: Map<string, Outcome>): void {
    const { queue, tag } = this.#how;
    const { source } = this.#place;
    const named = (t: TaskDetail) => (queue !== undefined || tag !== undefined) && (queue === undefined || t.queue === queue) && (tag === undefined || t.tags.includes(tag)) && (t.external === null || t.external.source === source);
    // By id, so by age: a part after what it is part of, and what is waited for before what waits, mostly.
    for (const t of [...there.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const parent = t.parent === null ? undefined : refs.get(t.parent);
      if (refs.has(t.id) || (parent === undefined && !named(t))) continue;
      const ref = `^${t.id}`;
      const terms = termsOfTask(t, (id) => refs.get(id));
      const after = terms.after.filter((r) => r.startsWith("^")).map((r) => r.slice(1));
      const status = statusOf(t);
      const added = this.#sides.write(ref, `added “${t.title}”`, (text) => {
        const more = addTask(text, t.id, terms, after, parent ?? null);
        return status === "open" ? more : setStatus(more, ref, status, null);
      });
      if (!added) continue;
      refs.set(t.id, ref);
      const said = saidOf(status, terms);
      this.agreed.tasks[ref] = { task: t.id, file: {}, there: said };
      outcomes.set(ref, { there: said, open: new Set(), compared: true, finish: null, again: false });
    }
  }
}

/** Run the sync. Exit 0 when the two are in step, 1 when something is left to settle, 2 for bad flags. */
export async function syncCommand(argv: readonly string[], io: Io): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const [file = DEFAULT_FILE, stray] = positional;
  const unknown = [...flags.keys()].filter((f) => !FLAGS.includes(f)).map((f) => `--${flagName(f)}`)[0] ?? stray;
  if (unknown !== undefined) throw new BadFlags(`sync does not take ${unknown}: see todospace help sync`);
  const organization = textFlag(flags, ORGANIZATION_FIELD) ?? io.env?.[ENV.organization] ?? "";
  if (organization === "") throw new BadFlags(`Name the organization with --organization or $${ENV.organization}.`);
  const preferred = textFlag(flags, "prefer");
  const prefer = SIDES.find((s) => s === preferred);
  if (preferred !== undefined && prefer === undefined) throw new BadFlags(`--prefer takes ${SIDES.join(" or ")}, not ${preferred}`);
  const [queue, tag, dryRun] = [textFlag(flags, "queue"), textFlag(flags, "tag"), bareFlag(flags, DRY_RUN)];
  const settle = settledBy(flags);
  const share = shareOf(flags);
  const client = connect(flags, io);
  if (!existsSync(file)) throw new Error(`there is no ${file}: make it first, empty if you like`);

  const text = readFileSync(file, "utf8");
  const place = await placeOf(io, file, flags);
  const record = recordOf(file);
  const agreed = readAgreed(record, organization, place.source);
  keepShare(agreed, share, record);
  const sides = new Sides(io, text, dryRun);
  const sync = new Sync(io, { client, organization }, place, { queue, tag, prefer, dryRun, settle, command, share }, agreed, sides);
  let failed: unknown = null;
  try {
    await sync.run();
  } catch (e) {
    failed = e;
  }
  if (dryRun) io.err("Nothing was changed.");
  else {
    // What was done is kept, even if the rest was not.
    if (readFileSync(file, "utf8") !== text) throw new Error(`${file} was changed while it was being synced, and was left as it now is: sync again`);
    if (sides.text !== text) replaceFile(file, sides.text);
    replaceFile(record, agreedText(sync.agreed));
  }
  for (const line of sides.left) io.err(line);
  if (failed !== null) {
    io.err(`stopped: ${refusal(failed)}. Sync again to go on.`);
    return 1;
  }
  io.err(`${String(sides.done)} changed, ${String(sides.left.length)} left to settle.`);
  return sides.left.length === 0 ? 0 : 1;
}
