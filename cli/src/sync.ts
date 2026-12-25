// `todospace sync` (PLAN §8.9): a Tasklines file and an organization kept in step. What changed on one
// side since they last agreed (agreed.ts) goes to the other; what changed on both is left, and told
// of, unless --prefer says whose word to take (merge.ts). New tasks in the file are reported as an import
// reports them; new parts of the file's tasks, and with --queue or --tag the tasks there, are added to it.
import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_VALUE_CURVE, IMPORTANCE, ORGANIZATION_FIELD, type AttemptOutcome, type InputOf, type TaskDetail } from "@todospace/spec";
import { agreedText, hashOf, readAgreed, recordOf, replaceFile, type Agreed, type Link, type Said } from "./agreed.ts";
import { CONNECTION_USAGE, ENV, connect, refusal } from "./call.ts";
import { CannotWrite, addTask, changeAfter, changeNeeds, changeTags, nameTask, setField, setNotes, setStatus, setTitle } from "./edit.ts";
import { BadFlags, bareFlag, flagName, parseFlags, textFlag } from "./flags.ts";
import { DEFAULT_FILE, DRY_RUN, IMPORT_FLAGS, placeOf, planFrom, readFile, send, settledBy, today, type Place } from "./import.ts";
import type { Io } from "./io.ts";
import { isFinished, mapTasks, refsIn, waitsIn, type MappedTask } from "./map.ts";
import { SIDES, mergeSeveral, mergeSingle, mergeStatus, type Both, type Side, type Status } from "./merge.ts";
import { readTasklines, type ListedTask, type TaskList } from "./tasklines.ts";
import { needsIn, tagIn, tagsIn, termsOfNew, termsOfTask, type Terms } from "./terms.ts";
import { statusOf, taskThere, unfinishedTasks, type Organization } from "./there.ts";

export const SYNC_USAGE = [
  "usage: todospace sync [TASKS.md] [--organization <id>] [--queue <queue>] [--tag <tag>] [--prefer file|todospace] [--needs <who or task>=<a,b>] [--source <name>] [--dry-run] [-- <command> [args...]]",
  `  and ${CONNECTION_USAGE.flags}`,
  "  Keeps a Tasklines file and an organization's tasks in step: what changed on one side goes to the other.",
  "  New tasks in the file are reported, as todospace import does, with the same --needs, --source and command after --.",
  "  What they last agreed on is kept in <file>.sync.json: commit it with the file.",
  "  --queue, --tag  The queue, or tag, for the file's new tasks; and the unfinished tasks there with it are added to the file",
  "  --prefer   Whose word to take where both changed the same thing (default: neither. It is told of, and left)",
  "  --dry-run  Change nothing, and say what would be",
  "  Exit 1 when something is left to settle.",
  ...CONNECTION_USAGE.lines,
];

const FLAGS = [...IMPORT_FLAGS, "prefer"];

const SINGLES = ["title", "body", "priority", "due", "start", "every", "est"] as const satisfies readonly (keyof Terms)[];
const SEVERALS = ["needs", "tags", "after"] as const satisfies readonly (keyof Terms)[];

type Edit = Omit<InputOf<"edit_task">, "organization" | "task">;

/** What one side says of a task, as it is compared and kept. */
const saidOf = (status: Status, terms: Terms | undefined): Said => ({ status, ...(terms ? { ...terms, body: hashOf(terms.body) } : {}) });
const messageOf = (e: unknown): string => (e instanceof CannotWrite ? `the file can't take it: ${e.message}` : refusal(e));

/** A file's text, read for a sync. */
interface Reading {
  list: TaskList;
  tasks: ReadonlyMap<string, ListedTask>;
  mapped: MappedTask[];
  /** What the file says of each unfinished task. */
  terms: ReadonlyMap<string, Terms>;
}
function readingOf(list: TaskList, source: string): Reading {
  const refs = refsIn(list);
  const mapped = mapTasks(list, source);
  const waits = waitsIn(list);
  // Not what an assignee stands for, which the import works out.
  const asWritten = ({ task, added }: MappedTask) => ({ ...task, needs: (task.needs ?? []).filter((n) => !added.some((a) => a.name === n)) });
  return { list, tasks: new Map(list.tasks.map((t) => [refs.get(t.id) ?? t.id, t])), mapped, terms: new Map(mapped.map((m) => [m.ref, termsOfNew(asWritten(m), waits.get(m.ref) ?? [])])) };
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
}

class Sync {
  readonly #io: Io;
  readonly #org: Organization;
  readonly #place: Place;
  readonly #how: How;
  readonly agreed: Agreed;
  text: string;
  done = 0;
  /** What is left to settle, in words: of new tasks, and as the last pass found it. */
  readonly #unreported = new Set<string>();
  #unsettled = new Set<string>();
  /** Whether something was finished or opened again, which may have changed other tasks, and lets its fields be compared. */
  #again = false;
  /** The tasks whose fields were compared in this pass. For others, what was agreed of them stays. */
  readonly #compared = new Set<string>();

  constructor(io: Io, org: Organization, place: Place, how: How, agreed: Agreed, text: string) {
    this.#io = io;
    this.#org = org;
    this.#place = place;
    this.#how = how;
    this.agreed = agreed;
    this.text = text;
  }

  #did(ref: string, side: Side, what: string): void {
    this.done++;
    this.#io.out(`${ref}: ${what} ${side === "file" ? "in the file" : "in todospace"}`);
  }
  #leave(ref: string, why: string): void {
    this.#unsettled.add(`${ref}: ${why}`);
  }
  get left(): string[] {
    return [...new Set([...this.#unreported, ...this.#unsettled])];
  }

  async run(): Promise<void> {
    await this.#pass(true);
    // What a dry run did not do there, another pass would take for a change.
    for (let n = 0; this.#again && !this.#how.dryRun && n < 5; n++) await this.#pass(false);
  }

  /** Change todospace. Answers whether it took it; a refusal is told of unless quiet. */
  async #push(ref: string, what: string, change: () => Promise<unknown>, quiet = false): Promise<boolean> {
    try {
      if (!this.#how.dryRun) await change();
    } catch (e) {
      if (!quiet) this.#leave(ref, `todospace did not take it (${what}): ${refusal(e)}`);
      return false;
    }
    this.#did(ref, "todospace", what);
    return true;
  }
  /** Change the file's text. Answers whether it took it. */
  #write(ref: string, what: string, change: (text: string) => string): boolean {
    try {
      this.text = change(this.text);
    } catch (e) {
      if (!(e instanceof CannotWrite)) throw e;
      this.#leave(ref, `${what} in todospace, but ${messageOf(e)}`);
      return false;
    }
    this.#did(ref, "file", what);
    return true;
  }

  /** Give each unfinished task that has none an ^id, which it keeps when it is renamed or moved. Answers the refs they had. */
  #name(list: TaskList): ReadonlyMap<string, string> {
    const refs = refsIn(list);
    const used = new Set(list.tasks.flatMap((t) => t.key ?? []));
    const had = new Map<string, string>();
    for (const t of list.tasks) {
      if (t.key !== null || isFinished(t)) continue;
      const was = refs.get(t.id) ?? t.id;
      const key = keyFor(t.title, used);
      // What it is part of may have been named since.
      const now = refsIn(readTasklines(this.text, today())).get(t.id) ?? was;
      if (!this.#write(was, `named ^${key}`, (text) => nameTask(text, now, key))) continue;
      used.add(key);
      had.set(`^${key}`, was);
      const link = this.agreed.tasks[was];
      if (link) this.agreed.tasks = { ...Object.fromEntries(Object.entries(this.agreed.tasks).filter(([ref]) => ref !== was)), [`^${key}`]: link };
    }
    return had;
  }

  /** The task, or where it repeats and is done, the one reported after it, and so on. */
  async #latest(task: TaskDetail): Promise<TaskDetail> {
    const next = task.state === "done" && task.next !== null ? await taskThere(this.#org, task.next) : null;
    return next === null ? task : await this.#latest(next);
  }

  /** The id of an unlinked task todospace already has: one the file named after it, or one with its reference. */
  async #known(mapped: MappedTask | undefined, ref: string, was: string | undefined, byReference: ReadonlyMap<string, string>): Promise<string | undefined> {
    const own = /^\^(tsk_[0-9A-Za-z_-]+)$/.exec(ref)?.[1];
    if (own !== undefined) return (await taskThere(this.#org, own))?.id;
    const found = byReference.get(ref) ?? (was === undefined ? undefined : byReference.get(was));
    if (found !== undefined || was === undefined || mapped === undefined) return found;
    // Perhaps imported by its title, and finished: a dry run says, and adds nothing.
    const { client, organization } = this.#org;
    const { created } = await client.call("report_needed", { organization, tasks: [{ ...mapped.task, external: { source: this.#place.source, id: was } }] }, { dryRun: true });
    return created[0]?.existing ? created[0].id : undefined;
  }

  /** Report what is new in the file, adding the ids given to ids. Answers the refs reported. */
  async #report(now: Reading, settled: readonly MappedTask[], ids: Map<string, string>): Promise<Set<string>> {
    // What is linked is settled, whatever the file leaves open about it.
    const plan = await planFrom(this.#io, settled.map((m) => (ids.has(m.ref) ? { ...m, questions: [] } : m)), now.list, this.#place, this.#how.command);
    for (const t of plan.left_out) if (!ids.has(t.ref)) this.#unreported.add(`${t.ref}: not reported: ${t.why.join("; ")}`);
    this.#unsent = new Set(plan.left_out.map((t) => t.ref).filter((ref) => !ids.has(ref)));
    for (const f of plan.finished) this.#unreported.add(`${f.ref}: the review found it finished, so tick it: ${f.notes}`);
    const fresh = plan.send.filter((t) => !ids.has(t.ref));
    for (const t of fresh) for (const n of t.notes) this.#io.err(`${t.ref}: ${n}`);
    const sent = new Set<string>();
    if (this.#how.dryRun) for (const t of fresh) this.#did(t.ref, "todospace", `reported “${t.task.title}”`);
    else {
      await send(this.#org.client, this.#org.organization, fresh, (made, title) => {
        ids.set(made.ref, made.id);
        if (made.existing) return;
        sent.add(made.ref);
        this.#compared.add(made.ref);
        const terms = now.terms.get(made.ref);
        // Its own fields, as they were sent; one the review added is not in the file.
        const task = fresh.find((t) => t.ref === made.ref);
        if (terms && task) this.#agree(made.ref, made.id, saidOf(now.tasks.get(made.ref)?.status ?? "open", terms), saidOf("open", termsOfNew(task.task, task.after)));
        this.#did(made.ref, "todospace", `reported “${title}”${made.possible_duplicate_of === null ? "" : `, which may repeat ${made.possible_duplicate_of},`}`);
      }, ids);
    }
    return sent;
  }

  async #pass(first: boolean): Promise<void> {
    this.#again = false;
    this.#unsettled = new Set();
    this.#compared.clear();
    const { source } = this.#place;
    const had: ReadonlyMap<string, string> = first ? this.#name(readFile(this.#io, source, this.text)) : new Map();
    const now = readingOf(readTasklines(this.text, today()), source);
    const there = await unfinishedTasks(this.#org);
    const byReference = new Map([...there.values()].flatMap((t) => (t.external?.source === source ? [[t.external.id, t.id] as const] : [])));

    const settled = this.#how.settle(now.mapped);
    const asSent = new Map(settled.map((m) => [m.ref, m]));
    const links = new Map(Object.entries(this.agreed.tasks));
    const ids = new Map([...links].map(([ref, { task }]) => [ref, task]));
    for (const ref of now.tasks.keys()) {
      if (ids.has(ref)) continue;
      const id = await this.#known(asSent.get(ref), ref, had.get(ref), byReference);
      if (id !== undefined) ids.set(ref, id);
    }

    const sent = first ? await this.#report(now, settled, ids) : new Set<string>();

    const refs = new Map([...ids].map(([ref, id]) => [id, ref]));
    const finishing: { ref: string; task: TaskDetail; status: Status }[] = [];
    for (const [ref, id] of ids) {
      if (sent.has(ref)) continue;
      const line = now.tasks.get(ref);
      const link = links.get(ref);
      let task = there.get(id);
      if (line === undefined) {
        // From a review, and never in the file.
        if (link === undefined) continue;
        if (task === undefined && isFinished({ status: link.there.status ?? "open" })) this.agreed.tasks = Object.fromEntries(Object.entries(this.agreed.tasks).filter(([r]) => r !== ref));
        else if ((task ??= (await taskThere(this.#org, id)) ?? undefined) !== undefined && !isFinished({ status: statusOf(task) })) this.#leave(ref, `gone from the file, but ${id} is unfinished in todospace: cancel it there, or put it back`);
        continue;
      }
      if (task === undefined) {
        // Finished on both sides, as it was.
        if (link !== undefined && isFinished({ status: link.there.status ?? "open" }) && line.status === link.file.status && !(line.status === "done" && line.recurrence !== null)) continue;
        const found = await taskThere(this.#org, id);
        if (found === null) {
          this.#leave(ref, `todospace has no task ${id}`);
          continue;
        }
        task = await this.#latest(found);
        ids.set(ref, task.id);
        refs.set(task.id, ref);
      }
      const finish = await this.#mergeTask(ref, task, line, now.terms.get(ref), asSent.get(ref), link, ids, refs);
      if (finish !== null) finishing.push({ ref, task, status: finish });
    }
    await this.#finish(finishing);
    this.#pull(there, ids);

    // The file's side is agreed as it now reads.
    const after = readingOf(readTasklines(this.text, today()), source);
    for (const [ref, link] of Object.entries(this.agreed.tasks)) {
      const line = after.tasks.get(ref);
      if (line === undefined) continue;
      const said = saidOf(line.status, this.#compared.has(ref) ? after.terms.get(ref) : undefined);
      const kept = Object.fromEntries(Object.entries(said).filter(([k]) => !this.#open.has(`${ref} ${k}`)));
      link.file = { ...link.file, ...kept };
    }
    this.#open.clear();
  }

  /** The file's tasks that were not reported this time. */
  #unsent: ReadonlySet<string> = new Set();
  /** What was left to settle, by ref and field: what was agreed of it stays as it was. */
  readonly #open = new Set<string>();

  #agree(ref: string, task: string, file: Said, there: Said): void {
    this.agreed.tasks[ref] = { task, file, there };
  }

  /** Bring one task, on both sides, into step. Answers the state todospace is still to give it, if it is to finish it. */
  async #mergeTask(ref: string, task: TaskDetail, line: ListedTask, written: Terms | undefined, asSent: MappedTask | undefined, link: Link | undefined, ids: ReadonlyMap<string, string>, refs: ReadonlyMap<string, string>): Promise<Status | null> {
    const { client, organization } = this.#org;
    const { prefer } = this.#how;
    const call = { organization, task: task.id };
    const terms = termsOfTask(task, (id) => refs.get(id));
    const status: Both<Status> = { file: line.status, there: statusOf(task) };
    const said = saidOf(status.there, terms);
    const comparable = !isFinished({ status: status.there }) && written !== undefined && asSent !== undefined;
    const there: Said = { ...link?.there, ...(comparable ? said : { status: status.there }) };
    this.#agree(ref, task.id, link?.file ?? {}, there);
    const leave = (field: keyof Said, why?: string) => {
      this.#open.add(`${ref} ${field}`);
      const [was, whole] = [link?.there, this.agreed.tasks[ref]];
      if (whole) whole.there = { ...Object.fromEntries(Object.entries(whole.there).filter(([k]) => k !== field)), ...(was?.[field] === undefined ? {} : { [field]: was[field] }) };
      if (why !== undefined) this.#leave(ref, why);
    };

    const agreedStatus = link?.file.status && link.there.status ? { file: link.file.status, there: link.there.status } : undefined;
    const verdict = mergeStatus(status, agreedStatus, prefer);
    let finish: Status | null = null;
    if (verdict === "conflict") leave("status", `${status.file} in the file, and ${status.there} in todospace: settle it, or say --prefer`);
    else if (verdict === "todospace") {
      if (!(await this.#mark(ref, task, status.there))) leave("status");
      else if (isFinished({ status: status.file })) this.#again = true;
    } else if (verdict === "file") {
      if (!isFinished({ status: status.file })) {
        if (await this.#push(ref, "opened again", () => client.call("reopen_task", { ...call, reason: `Open in ${this.#place.source}` }))) {
          there.status = "open";
          this.#again = true;
        } else leave("status");
      } else {
        finish = status.file;
        // Until it is.
        leave("status");
      }
    }
    if (!comparable) return finish;
    this.#compared.add(ref);

    const edit: Edit = {};
    const edited: (keyof Said)[] = [];
    for (const field of SINGLES) {
      const [here, other] = [written[field], terms[field]];
      if (other === undefined) {
        // Todospace has one, such as a window, that the file can't say.
        if (link?.file[field] === undefined || link.file[field] === here) continue;
        if (prefer === "file") {
          Object.assign(edit, this.#editOf(field, asSent.task));
          edited.push(field);
        } else leave(field, `its ${field} changed in the file, but what todospace has is more than Tasklines can say: settle it there, or say --prefer file`);
        continue;
      }
      const base = link?.file[field] !== undefined && link.there[field] !== undefined ? { file: link.file[field], there: link.there[field] } : undefined;
      const kept = (v: typeof here) => (field === "body" ? hashOf(String(v)) : v);
      const way = mergeSingle<unknown>({ file: kept(here), there: kept(other) }, base, prefer);
      if (way === "conflict") leave(field, `its ${field} is ${field === "body" ? "changed in both" : `“${String(here ?? "none")}” in the file, and “${String(other ?? "none")}” in todospace`}: settle it, or say --prefer`);
      else if (way === "file") {
        Object.assign(edit, this.#editOf(field, asSent.task));
        edited.push(field);
      } else if (way === "todospace" && !this.#set(ref, field, terms)) leave(field);
    }

    for (const field of SEVERALS) {
      const base = link?.file[field] && link.there[field] ? { file: link.file[field], there: link.there[field] } : undefined;
      const { file, todospace } = mergeSeveral({ file: written[field], there: terms[field] }, base);
      const change = { after: changeAfter, needs: changeNeeds, tags: changeTags }[field];
      const says = ({ add, remove }: typeof file) => `${field} ${[...add.map((n) => `+${n}`), ...remove.map((n) => `-${n}`)].join(" ")}`;
      if (file.add.length + file.remove.length > 0 && !this.#write(ref, says(file), (text) => change(text, ref, file.add, file.remove))) leave(field);
      if (todospace.add.length + todospace.remove.length === 0) continue;
      if (field === "after") {
        for (const [on, add] of [...todospace.add.map((r) => [r, true] as const), ...todospace.remove.map((r) => [r, false] as const)]) {
          const after = ids.get(on);
          if (after === undefined) {
            // Told of already, and to be said once it is reported. Any other was finished before todospace heard of it.
            if (add && this.#unsent.has(on)) leave(field);
            continue;
          }
          if (!(await this.#push(ref, `${add ? "waits" : "no longer waits"} for ${on}`, () => client.call(add ? "add_edge" : "remove_edge", { ...call, after })))) leave(field);
        }
        const whole = this.agreed.tasks[ref];
        if (whole && !this.#open.has(`${ref} ${field}`)) whole.there = { ...whole.there, after: [...terms.after.filter((r) => !todospace.remove.includes(r)), ...todospace.add.filter((r) => ids.has(r))].sort() };
      } else {
        const names = field === "needs" ? needsIn : tagsIn;
        const removed = task[field].filter((n) => !todospace.remove.includes(field === "needs" ? n.toLowerCase() : tagIn(n)));
        edit[field] = [...removed, ...todospace.add];
        there[field] = names(edit[field]);
        edited.push(field);
      }
    }
    if (edited.length === 0) return finish;
    const push = (fields: readonly (keyof Said)[], quiet: boolean) => {
      const part = Object.fromEntries(Object.entries(edit).filter(([k]) => fields.some((f) => FIELD_OF[f] === k)));
      return this.#push(ref, `changed ${fields.join(", ")}`, () => client.call("edit_task", { ...call, ...part }), quiet);
    };
    const took = new Set<keyof Said>();
    // One refused, such as for a task a worker holds, does not hold back the others.
    if (await push(edited, edited.length > 1)) for (const f of edited) took.add(f);
    else if (edited.length > 1) for (const f of edited) if (await push([f], false)) took.add(f);
    const now = saidOf(status.there, written);
    const whole = this.agreed.tasks[ref];
    for (const f of edited) {
      if (!took.has(f)) leave(f);
      else if (whole) whole.there = { ...whole.there, [f]: f === "needs" || f === "tags" ? there[f] : now[f] };
    }
    return finish;
  }

  /** The input of edit_task that makes a field what the file says. */
  #editOf(field: (typeof SINGLES)[number], t: MappedTask["task"]): Edit {
    switch (field) {
      case "title":
        return { title: t.title };
      case "body":
        return { body: t.body ?? "" };
      case "priority":
        return { importance: t.importance ?? IMPORTANCE.default };
      case "due":
        return { value_curve: t.value_curve ?? DEFAULT_VALUE_CURVE };
      case "start":
        return { not_before: t.not_before ?? null };
      case "every":
        return { every: t.every ?? null };
      case "est":
        return { est: t.est ?? null };
    }
  }

  /** Make a field of the file's task what todospace says. */
  #set(ref: string, field: (typeof SINGLES)[number], t: Terms): boolean {
    const what = field === "body" ? "changed its notes" : `${field} ${String(t[field] ?? "none")}`;
    return this.#write(ref, what, (text) => {
      switch (field) {
        case "title":
          return setTitle(text, ref, t.title);
        case "body":
          return setNotes(text, ref, t.body);
        case "est":
          return setField(text, ref, field, t.est);
        case "priority":
          return setField(text, ref, field, t.priority);
        case "due":
        case "start":
        case "every":
          return setField(text, ref, field, t[field] ?? null);
      }
    });
  }

  /** Mark the file's task as todospace has it, saying of one done when, and what its worker said. */
  async #mark(ref: string, task: TaskDetail, status: Status): Promise<boolean> {
    let on = today();
    let said = "";
    if (status === "done") {
      const { attempts } = await this.#org.client.call("list_attempts", { organization: this.#org.organization, task: task.id });
      const last = attempts.find((a) => a.outcome === ("done" satisfies AttemptOutcome));
      if (last?.ended_at) on = last.ended_at.slice(0, 10);
      said = [last?.notes ?? "", (last?.evidence ?? []).map((e) => `${e.kind} ${e.ref}`).join(", ")].filter((x) => x !== "").join("\n");
    }
    return this.#write(ref, status, (text) => {
      const marked = setStatus(text, ref, status, on);
      return said === "" ? marked : setNotes(marked, ref, `Done: ${said}`, { add: true });
    });
  }

  /** Finish in todospace what the file has finished: again and again, since one may wait for another. */
  async #finish(finishing: readonly { ref: string; task: TaskDetail; status: Status }[]): Promise<void> {
    const { client, organization } = this.#org;
    const why = `Marked so in ${this.#place.source}`;
    let left = [...finishing];
    for (let before = -1; before !== left.length && left.length > 0; ) {
      before = left.length;
      const refused: typeof left = [];
      for (const f of left) {
        const call = { organization, task: f.task.id };
        const finish = () => (f.status === "done" ? client.call("finish_task", { ...call, notes: why }) : client.call("cancel_task", { ...call, reason: why }));
        // Perhaps with one before it.
        const already = async () => !this.#how.dryRun && statusOf((await taskThere(this.#org, f.task.id)) ?? f.task) === f.status;
        if ((await this.#push(f.ref, f.status, finish, true)) || (await already())) {
          this.#open.delete(`${f.ref} status`);
          const link = this.agreed.tasks[f.ref];
          if (link) link.there = { ...link.there, status: f.status };
          this.#again = true;
        } else refused.push(f);
      }
      left = refused;
    }
    // Asked once more, to say why not.
    for (const f of left) {
      const call = { organization, task: f.task.id };
      await this.#push(f.ref, f.status, () => (f.status === "done" ? client.call("finish_task", { ...call, notes: why }) : client.call("cancel_task", { ...call, reason: why })));
    }
  }

  /** Add to the file the parts todospace has of its tasks, and what --queue or --tag names. */
  #pull(there: ReadonlyMap<string, TaskDetail>, ids: ReadonlyMap<string, string>): void {
    const { queue, tag } = this.#how;
    const { source } = this.#place;
    const refs = new Map([...ids].map(([ref, id]) => [id, ref]));
    const named = (t: TaskDetail) => (queue !== undefined || tag !== undefined) && (queue === undefined || t.queue === queue) && (tag === undefined || t.tags.includes(tag)) && (t.external === null || t.external.source === source);
    // By id, so by age: a part after what it is part of, and what is waited for before what waits, mostly.
    for (const t of [...there.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const parent = t.parent === null ? undefined : refs.get(t.parent);
      if (refs.has(t.id) || (parent === undefined && !named(t))) continue;
      const ref = `^${t.id}`;
      const terms = termsOfTask(t, (id) => refs.get(id));
      const after = terms.after.filter((r) => r.startsWith("^")).map((r) => r.slice(1));
      const status = statusOf(t);
      if (!this.#write(ref, `added “${t.title}”`, (text) => {
        const added = addTask(text, t.id, terms, after, parent ?? null);
        return status === "open" ? added : setStatus(added, ref, status, null);
      })) continue;
      refs.set(t.id, ref);
      this.#agree(ref, t.id, {}, saidOf(status, terms));
      this.#compared.add(ref);
    }
  }
}

/** The input field of edit_task for each thing the file says. */
const FIELD_OF: Partial<Record<keyof Said, keyof Edit>> = { title: "title", body: "body", priority: "importance", due: "value_curve", start: "not_before", every: "every", est: "est", needs: "needs", tags: "tags" };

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
  const client = connect(flags, io);
  if (!existsSync(file)) throw new Error(`there is no ${file}: make it first, empty if you like`);

  const text = readFileSync(file, "utf8");
  const place = await placeOf(io, file, flags);
  const record = recordOf(file);
  const sync = new Sync(io, { client, organization }, place, { queue, tag, prefer, dryRun, settle, command }, readAgreed(record, organization, place.source), text);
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
    if (sync.text !== text) replaceFile(file, sync.text);
    replaceFile(record, agreedText(sync.agreed));
  }
  for (const line of sync.left) io.err(line);
  if (failed !== null) {
    io.err(`stopped: ${refusal(failed)}. Sync again to go on.`);
    return 1;
  }
  io.err(`${String(sync.done)} changed, ${String(sync.left.length)} left to settle.`);
  return sync.left.length === 0 ? 0 : 1;
}
