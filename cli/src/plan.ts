// What an import is to send, and what it leaves out (PLAN §8.9): a dry run prints it as JSON, a
// person can read and change it, and a later run sends it as it then is.
import { NEW_TASK, problemText, problemsText, s, validate, type Infer } from "@todospace/spec";
import type { MappedTask, Question } from "./map.ts";
import type { Reviewed } from "./review.ts";
import { asShared, type Share } from "./share.ts";
import type { TaskList } from "./tasklines.ts";

const REF = s.str({ minLength: 1, description: "What the task is known by: its external reference's id" });
const SAID = s.arr(s.str());
const EVIDENCE = s.arr(s.obj({ kind: s.str(), ref: s.str() }));
const PLANNED = { ref: REF, task: NEW_TASK, after: s.arr(REF, { description: "What it waits for, by ref, all in send" }) };

const PLAN = s.obj({
  source: s.str({ description: "Where the tasks are from: a repository, and its file" }),
  send: s.arr(s.obj({ ...PLANNED, notes: SAID }), { description: "What to report. Only this is sent" }),
  left_out: s.arr(s.obj({ ...PLANNED, why: SAID }), { description: "What is not sent, and why. Move one to send, without its why and with notes, to send it" }),
  "stays?": s.arr(s.obj({ ref: REF, waits_for: s.arr(REF) }), { description: "What --only names, but waits for a task that stays in the file, and so stays too. The others that stay are not listed" }),
  finished: s.arr(s.obj({ ref: REF, title: s.str(), notes: s.str(), evidence: EVIDENCE }), { description: "What the review found finished" }),
  closed: s.arr(s.obj({ ref: REF, title: s.str() }), { description: "What the file says is finished: listed if it is unfinished in todospace, and never sent" }),
});
export type Plan = Infer<typeof PLAN>;

/** A question in words. */
function sayQuestion(q: Question): string {
  switch (q.kind) {
    case "in_progress":
      return "it is in progress, and only the repository shows what is left: name a command to review it after --";
    case "needs": {
      const who = q.assignees.map((a) => `@${a}`).join(" and ");
      const doubt = {
        unknown_assignee: `the file does not say what ${who} can do`,
        assignee_lacks: `it needs something ${who} can't do`,
        others_offer: `others can do what it needs, so naming ${who} may mean more`,
        no_needs: `it is for ${who}, and does not say what it needs`,
      }[q.doubt];
      const maybe = q.candidates.map((c) => c.name).join(", ");
      return `${doubt}${maybe ? ` (perhaps ${maybe})` : ""}: settle it with --needs`;
    }
    case "state":
      return { done_date: "it has a done: date but is not ticked", done_note: "its notes say it is done but it is not ticked", parts_finished: "all its parts are finished but it is not", parent_done: "what it is part of is done" }[q.because];
    case "prerequisite":
      return `it waits for ${q.missing}, and no task is called that`;
    case "cycle":
      return `it would wait for itself: ${[...q.through, q.through[0]].join(" → ")}`;
    case "unfit":
      return `todospace would refuse it: ${problemsText(q.problems)}`;
  }
}

/** The tasks that wait for one that stays, or for one of these, each with which: todospace would take one for ready whose prerequisite it does not know. */
function waitingFor(staying: ReadonlySet<string>, tasks: readonly MappedTask[]): NonNullable<Plan["stays"]> {
  const held = new Map<string, string[]>();
  for (let before = -1; before !== held.size; ) {
    before = held.size;
    for (const t of tasks) {
      const on = t.after.filter((a) => staying.has(a) || held.has(a));
      if (on.length > 0 && !staying.has(t.ref) && !held.has(t.ref)) held.set(t.ref, on);
    }
  }
  return [...held].map(([ref, waits_for]) => ({ ref, waits_for }));
}

/** What of the file goes: how, and the refs of the tasks that stay. */
export interface Going {
  share: Share;
  staying: ReadonlySet<string>;
}

/** The plan: every settled task but those that wait for an unsettled one, prerequisites first. */
export function planOf(reviewed: Reviewed, { tasks: listed }: TaskList, source: string, closed: Plan["closed"], { share, staying }: Going = { share: { only: undefined, notes: true }, staying: new Set() }): Plan {
  const { finished, unsettled } = reviewed;
  const stays = waitingFor(staying, reviewed.tasks);
  const kept = new Set([...staying, ...stays.map((t) => t.ref)]);
  // The review may have given one a text of its own.
  const tasks = reviewed.tasks.filter((t) => !kept.has(t.ref)).map((t) => asShared(t, share));
  const why = new Map<string, string[]>(tasks.filter((t) => t.questions.length > 0).map((t) => [t.ref, [...(unsettled.get(t.ref) ?? []), ...t.questions.map(sayQuestion)]]));
  for (let before = -1; before !== why.size; ) {
    before = why.size;
    for (const t of tasks) {
      const held = t.after.filter((a) => why.has(a));
      if (held.length > 0 && !why.has(t.ref)) why.set(t.ref, [`it waits for ${held.join(", ")}, left out`]);
    }
  }
  const notesOn = (t: MappedTask) => [
    ...t.added.map((a) => `needs ${a.name}: ${a.because}`),
    ...(t.kept.length > 0 ? [`no field for ${t.kept.join(" ")}: ${share.notes ? "it is in the body" : "it stays in the file"}`] : []),
    ...(t.unnamed && listed.some((l) => l.source.line === t.line) ? ["it has no ^id, so renaming or moving it makes it a new task"] : []),
  ];
  return {
    source,
    send: inOrder(tasks.filter((t) => !why.has(t.ref))).map((t) => ({ ref: t.ref, task: t.task, after: t.after, notes: notesOn(t) })),
    left_out: tasks.flatMap((t) => (why.has(t.ref) ? [{ ref: t.ref, task: t.task, after: t.after, why: why.get(t.ref) ?? [] }] : [])),
    ...(stays.length > 0 ? { stays } : {}),
    finished,
    closed: closed.filter((t) => !staying.has(t.ref)),
  };
}

/** Tasks with each after all it waits for, otherwise as they came. Throws if that can't be. */
function inOrder<T extends { ref: string; after: readonly string[] }>(tasks: readonly T[]): T[] {
  const refs = new Set(tasks.map((t) => t.ref));
  const placed = new Set<string>();
  const order: T[] = [];
  for (let left = [...tasks]; left.length > 0; ) {
    const later: T[] = [];
    for (const t of left) {
      if (t.after.some((a) => refs.has(a) && !placed.has(a))) later.push(t);
      else {
        placed.add(t.ref);
        order.push(t);
      }
    }
    if (later.length === left.length) throw new Error(`these tasks wait for each other: ${later.map((t) => t.ref).join(", ")}`);
    left = later;
  }
  return order;
}

/** A plan from its JSON, which a person may have changed. Throws, saying what is wrong. */
export function readPlan(text: string): Plan {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("the plan is not JSON");
  }
  const { value: plan, problems } = validate(PLAN, json);
  const wrong = problems.map(problemText);
  if (wrong.length === 0) {
    const refs = new Set(plan.send.map((t) => t.ref));
    if (refs.size < plan.send.length) wrong.push("send has the same ref twice");
    for (const t of plan.send) {
      if (t.task.external?.id !== t.ref || t.task.external.source !== plan.source) wrong.push(`${t.ref}: task.external must be the plan's source and this ref`);
      for (const a of t.after) if (!refs.has(a)) wrong.push(`${t.ref} waits for ${a}, which is not in send`);
    }
  }
  if (wrong.length > 0) throw new Error(`the plan can't be sent: ${wrong.join("; ")}`);
  return { ...plan, send: inOrder(plan.send) };
}
