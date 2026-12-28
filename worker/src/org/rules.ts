// Tasks the system adds about others (PLAN §5.8): to split one, to find out or try out what it
// needs, to review it, or to find why it keeps failing. Each is an ordinary task, given out like any
// other, and the one it is about goes on meanwhile. What each rule is, when and with what words, is one
// record in worker/src/analysis/rules.ts. No rule adds a task about one that a rule added.
import { DAY_MS, LONGEST, MOST, SYSTEM_ACTOR, SYSTEM_RULES, capabilitiesOf, capabilitySignature, characters, cut, isRecord, isSatisfied, parseJson, FAILURE_CLASSES, defined, type AttemptOutcome, type FailureClass, type InputOf, type ReplyOf, type SystemRule, type TaskState } from "@todospace/spec";
import { NO_LIMITS } from "../analysis/capabilities.ts";
import { RULES, rulesDue, rulesOnDone, rulesOnReport, type Added, type BadEnd } from "../analysis/rules.ts";
import { ApiError } from "../errors.ts";
import { decompose, insertTasks, type Part } from "./adding.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { addEdge, parentOf } from "./graph.ts";
import { leaseOn, takeBack, type Lease } from "./leases.ts";
import { addNote } from "./notes.ts";
import { rulePolicy } from "./policies.ts";
import { requireAsked } from "./results.ts";
import { BAD_ENDS, WORKABLE_STATES, isWorkable, outcomeIn, stateIn, stateIs } from "./sets.ts";
import { changeState } from "./state.ts";
import { changeTask, withdraw } from "./upkeep.ts";
import { taskView } from "./views.ts";

type Subject = { id: string; title: string; queue: string; needs: string; importance: number; state: TaskState; origin: SystemRule | null; related_to: string | null; tags_json: string };
const find = (db: OrgDb, id: string): Subject | undefined => db.one<Subject>("SELECT id, title, queue, needs, importance, state, origin, related_to, tags_json FROM tasks WHERE id = ?", id);

/** The system, in the call that made it act. */
export const asSystem = (call: OrgCall): OrgCall => ({ org: call.org, actor: SYSTEM_ACTOR, credential: null, ...NO_LIMITS, now: call.now });

/** Add a rule's task about another, unless the system has added too many: then it is left out, and what made it act goes on. */
function add(db: OrgDb, call: OrgCall, rule: SystemRule, about: Subject, place: { parent?: string; after?: readonly string[] } = {}): string | null {
  const today = db.one<{ n: number }>("SELECT COUNT(*) AS n FROM tasks WHERE origin IS NOT NULL AND created_at > ?", call.now - DAY_MS)?.n ?? 0;
  if (today >= rulePolicy(db).a_day || !db.hasRoom(1, call.now)) return null;
  const { title, body, needs, by_another, tags } = RULES[rule];
  const task = {
    title: cut(`${title}: ${about.title}`, LONGEST.title),
    body: body(about.id),
    queue: about.queue,
    importance: about.importance,
    needs: [...needs, ...(by_another ? [] : capabilitiesOf(about.needs))],
    related_to: about.id,
    origin: rule,
    tags,
    ...place,
  };
  return insertTasks(db, asSystem(call), [task])[0] ?? null;
}

/** How many of a task's latest attempts count. */
const LATELY = 100;
const classOf = (failure_json: string | null): FailureClass => {
  const failure = parseJson(failure_json ?? "null");
  return FAILURE_CLASSES.find((c) => isRecord(failure) && failure.class === c) ?? "other";
};

/** The rules that would add a task about this one as it has gone so far. */
function due(db: OrgDb, id: string): SystemRule[] {
  const ends = db
    .all<{ outcome: AttemptOutcome; failure_json: string | null; ended_at: number }>(`SELECT outcome, failure_json, ended_at FROM attempts WHERE task_id = ? AND ${outcomeIn(BAD_ENDS)} ORDER BY number DESC LIMIT ?`, id, LATELY)
    .map((a): BadEnd => ({ class: a.outcome === ("failed" satisfies AttemptOutcome) ? classOf(a.failure_json) : null, at: a.ended_at }));
  const last: Partial<Record<SystemRule, Added>> = {};
  for (const a of db.all<{ origin: SystemRule; state: TaskState; created_at: number }>("SELECT origin, state, created_at FROM tasks WHERE origin IS NOT NULL AND related_to = ?", id)) {
    const before = last[a.origin];
    last[a.origin] = { at: Math.max(a.created_at, before?.at ?? 0), unfinished: !isSatisfied(a.state) || before?.unfinished === true };
  }
  return rulesDue(ends, last, rulePolicy(db));
}

/** An attempt at a task failed, or its lease expired: add what the rules say. */
export function afterBadEnd(db: OrgDb, call: OrgCall, id: string): { id: string; rule: SystemRule }[] {
  const task = find(db, id);
  if (task === undefined || task.origin !== null) return [];
  return due(db, id).flatMap((rule) => {
    const added = add(db, call, rule, task);
    return added === null ? [] : [{ id: added, rule }];
  });
}

type Retry = Extract<InputOf<"report_done">, { outcome: "failed" }>["retry"];

/** Change a failed task as its worker says, before it is tried again. Answers the fields that changed. */
export function changeForRetry(db: OrgDb, call: OrgCall, id: string, retry: Retry): string[] {
  if (retry === undefined || rulePolicy(db).change_retries === 0) return [];
  const was = taskView(db, id, call.now);
  const { add_details, add_needs, est } = retry;
  const body = [was.body, add_details].filter(Boolean).join("\n\n");
  const needs = capabilitiesOf(capabilitySignature([...was.needs, ...(add_needs ?? [])]));
  if (characters(body) > LONGEST.body) throw new ApiError("validation_failed", "retry.add_details: the task's details would be too long; say it in notes", { reason: "too_long" });
  if (needs.length > MOST.needs) throw new ApiError("validation_failed", `retry.add_needs: a task needs ${String(MOST.needs)} capabilities at most`, { reason: "too_many" });
  const now = changeTask(db, call, id, { body, needs, ...defined({ est }) }, false);
  return (["body", "needs", "est"] as const).filter((f) => JSON.stringify(now[f]) !== JSON.stringify(was[f]));
}

/** Tasks were reported: one estimated to take too long waits for what the rules add. A part does not, so that splitting ends. */
export function afterReport(db: OrgDb, call: OrgCall, ids: readonly string[]): void {
  const policy = rulePolicy(db);
  if (rulesOnReport(Infinity, policy).length === 0) return;
  for (const id of ids) {
    const est = db.one<{ h: number }>("SELECT est_p50_h AS h FROM tasks WHERE id = ? AND est_p50_h IS NOT NULL AND parent IS NULL", id);
    const task = est && find(db, id);
    if (task === undefined) continue;
    for (const rule of rulesOnReport(est?.h ?? 0, policy)) {
      const added = add(db, call, rule, task);
      if (added !== null) addEdge(db, asSystem(call), id, added);
    }
  }
}

/** The rules that add a task once this one is done. */
function onDone(db: OrgDb, task: Subject): SystemRule[] {
  const tags = parseJson(task.tags_json);
  return task.origin === null && Array.isArray(tags) ? rulesOnDone(tags.map(String), rulePolicy(db)) : [];
}

/**
 * A task is about to be done: add what a rule says is to follow it. It is another part of whatever
 * the task is a part of, and what waits for the task waits for it too. It waits for the task, so
 * that if that is opened again it comes after.
 */
function addAfter(db: OrgDb, call: OrgCall, rule: SystemRule, task: Subject): void {
  const parent = parentOf(db, task.id);
  const before = db.all<{ state: TaskState }>("SELECT state FROM tasks WHERE origin IS NOT NULL AND related_to = ? AND origin = ?", task.id, rule);
  if (before.some((r) => !isSatisfied(r.state))) return;
  const waiting = db.all<{ id: string; state: TaskState }>("SELECT t.id, t.state FROM edges e CROSS JOIN tasks t ON t.id = e.task_id WHERE e.after_id = ? AND e.via IS NULL", task.id).filter((t) => !isSatisfied(t.state));
  const added = add(db, call, rule, task, { after: [task.id], ...(parent === null ? {} : { parent }) });
  if (added !== null) for (const t of waiting) addEdge(db, asSystem(call), t.id, added);
}

/** A worker's task is done: finish it, and see to what the rules say of it. */
export function complete(db: OrgDb, call: OrgCall, lease: Lease, report: Pick<InputOf<"finish_task">, "result" | "notes" | "evidence">): void {
  const task = find(db, lease.task_id);
  if (task === undefined) return;
  for (const rule of onDone(db, task)) addAfter(db, call, rule, task);
  changeState(db, call, task.id, "done", { data: { lease: lease.id } });
  withdraw(db, call, task.id);
  // What was found out about a task goes with it.
  if (task.origin === null || task.related_to === null || Object.keys(defined(report)).length === 0) return;
  const { result, evidence } = report;
  const said = [result?.choice, result?.text, report.notes].filter(Boolean).join("\n\n") || "Done.";
  addNote(db, call, { organization: call.org, task: task.related_to, text: cut(`${task.title} (${task.id})\n\n${said}`, LONGEST.notes), ...defined({ evidence }) });
}

/**
 * A worker's task moves into its parts. One the system added to split another gives its parts to
 * that one, whoever holds it, and is done. Answers the task they are parts of, with their ids.
 */
export function split(db: OrgDb, call: OrgCall, lease: Lease, parts: readonly Part[]): { task: string; parts: string[] } {
  const own = find(db, lease.task_id);
  if (own === undefined) throw new Error(`no task ${lease.task_id} to split`);
  const about = own.related_to === null || own.origin === null ? undefined : find(db, own.related_to);
  const whole = own.origin !== null && RULES[own.origin].splits && about !== undefined && isWorkable(about.state) ? about : own;
  requireAsked(db, whole.id, parts);
  if (whole !== own) {
    changeState(db, call, own.id, "done", { data: { lease: lease.id } });
    const held = leaseOn(db, whole.id);
    if (held !== null) takeBack(db, call, held);
  }
  // The parts of a review put right what was done, so they need what that did.
  const ids = decompose(db, call, whole.id, parts, whole === own && about !== undefined ? capabilitiesOf(about.needs) : undefined);
  for (const rule of onDone(db, whole)) add(db, call, rule, whole, { parent: whole.id, after: ids });
  withdraw(db, call, whole.id);
  return { task: whole.id, parts: ids };
}

/** How much a dry run of the rules looks at, and shows for each. */
const TRIED = { attempts: 1000, tasks: 20 } as const;

/** In SQL, whether a task t is one a rule may add another about. */
const ABOUT_THESE = `${stateIn(WORKABLE_STATES, "t")} AND t.origin IS NULL`;

/** What the rules in force would add about unfinished tasks as they are. */
export function wouldAdd(db: OrgDb): ReplyOf<"set_policy">["would_add"] {
  const policy = rulePolicy(db);
  type Named = { id: string; title: string };
  const shown = new Map<SystemRule, Named[]>();
  const show = (rule: SystemRule, tasks: readonly Named[]) => shown.set(rule, [...(shown.get(rule) ?? []), ...tasks].slice(0, TRIED.tasks));
  const failed = db.all<Named>(
    `SELECT DISTINCT t.id, t.title FROM (SELECT task_id, outcome FROM attempts ORDER BY rowid DESC LIMIT ${String(TRIED.attempts)}) a CROSS JOIN tasks t ON t.id = a.task_id
     WHERE ${outcomeIn(BAD_ENDS, "a")} AND ${ABOUT_THESE}`,
  );
  for (const t of failed) for (const rule of due(db, t.id)) show(rule, [t]);
  for (const rule of SYSTEM_RULES) {
    const { longer_than, tagged } = RULES[rule];
    if (longer_than !== null && policy[longer_than] > 0) {
      show(rule, db.all<Named>(`SELECT id, title FROM tasks WHERE ${stateIs("open")} AND est_p50_h > ? AND parent IS NULL AND origin IS NULL ORDER BY id LIMIT ?`, policy[longer_than], TRIED.tasks));
    }
    if (tagged !== null && policy[tagged.setting] === 1) {
      show(rule, db.all<Named>(`SELECT DISTINCT t.id, t.title FROM json_each(?) CROSS JOIN task_tags g ON g.tag = value CROSS JOIN tasks t ON t.id = g.task_id WHERE ${ABOUT_THESE} LIMIT ?`, JSON.stringify(tagged.tags), TRIED.tasks));
    }
  }
  return [...shown].flatMap(([rule, tasks]) => [...new Map(tasks.map(({ id, title }) => [id, { id, title, rule }])).values()]);
}
