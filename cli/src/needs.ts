// What an assignee stands for (PLAN §8.9), checked against spec/vectors/import-needs.json. In a
// Tasklines file who: usually says what a task takes, so importing one turns it into needs, and
// never names a person. Requiring all an assignee can do would leave tasks few workers can take, so
// what the file does not settle is a question for the importer, with candidates.

/** What the rule reads of a task: the capabilities it says it needs, and whom it is assigned to. */
export interface Assigned {
  needs: readonly string[];
  assignees: readonly string[];
}
/** What the rule reads of a person: their name, and what they can do. */
export interface Able {
  key: string;
  can: readonly string[];
}

/** Why the file does not say what an assignee stands for. */
export type Doubt =
  /** An assignee has no @ line, or one that says nothing they can do. */
  | "unknown_assignee"
  /** The task needs something no assignee can do. */
  | "assignee_lacks"
  /** Someone else offers all it needs, so naming the assignee may mean more. */
  | "others_offer"
  /** It says nothing it needs, and the assignee can do several things. */
  | "no_needs";

export interface Capability {
  name: string;
  /** Why it was added, or may be meant. */
  because: string;
}

export type WorkedOut =
  | { sure: true; /** What the task is to need. */ needs: string[]; /** Those of them the task did not say. */ added: Capability[] }
  | { sure: false; /** What the task says it needs. */ needs: string[]; doubt: Doubt; /** What may be meant as well, the likeliest first. */ candidates: Capability[] };

/** How many of an assignee's other tasks must say what they need before what all of them need is taken to be meant. */
const ENOUGH = 3;

const names = (keys: readonly string[]) => keys.map((k) => `@${k}`).join(" and ");

/** The capabilities a task needs once its assignees are read as what it takes. others: every other task, finished ones too. */
export function workOutNeeds(task: Assigned, people: readonly Able[], others: readonly Assigned[]): WorkedOut {
  const { assignees } = task;
  const needs = [...task.needs];
  if (assignees.length === 0) return { sure: true, needs, added: [] };

  const theirs = others.filter((o) => o.needs.length > 0 && o.assignees.some((a) => assignees.includes(a)));
  const uses = (name: string) => theirs.filter((o) => o.needs.includes(name)).length;
  const doubt = (why: Doubt, candidates: Iterable<string>): WorkedOut => ({
    sure: false,
    needs,
    doubt: why,
    candidates: [...new Set(candidates)]
      .filter((c) => !needs.includes(c))
      .sort((a, b) => uses(b) - uses(a) || (a < b ? -1 : 1))
      .map((name) => ({ name, because: `${String(uses(name))} of the ${String(theirs.length)} other tasks for ${names(assignees)} that say what they need, need it` })),
  });

  const known = people.filter((p) => assignees.includes(p.key) && p.can.length > 0);
  if (known.length < new Set(assignees).size) return doubt("unknown_assignee", [...known.flatMap((p) => p.can), ...theirs.flatMap((o) => o.needs)]);
  const can = [...new Set(known.flatMap((p) => p.can))];

  if (needs.length === 0) {
    const [only, another] = can;
    if (only !== undefined && another === undefined) return { sure: true, needs: [only], added: [{ name: only, because: `it is all ${names(assignees)} can do` }] };
    // What every one of their tasks needs, this one does too: with several assignees, whose task it is like is not known.
    const always = known.length === 1 && theirs.length >= ENOUGH ? can.filter((c) => uses(c) === theirs.length) : [];
    if (always.length === 0) return doubt("no_needs", can);
    return { sure: true, needs: always, added: always.map((name) => ({ name, because: `all ${String(theirs.length)} other tasks for ${names(assignees)} that say what they need, need it` })) };
  }

  if (needs.some((n) => !can.includes(n))) return doubt("assignee_lacks", can);
  // What sets the assignees apart from everyone else who offers what it needs. With nobody else, its
  // needs explain them already; with nothing, naming them only chose among equals.
  const rivals = people.filter((p) => !assignees.includes(p.key) && needs.every((n) => p.can.includes(n)));
  const apart = can.filter((c) => rivals.some((p) => !p.can.includes(c)));
  return apart.length === 0 ? { sure: true, needs, added: [] } : doubt("others_offer", apart);
}
