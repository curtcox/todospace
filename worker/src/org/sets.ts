// The sets of task states and attempt outcomes the organization's rules are about, each named once
// for what it is for, and the SQL made from them. No query writes a state or an outcome itself, but
// for the migrations. SQLite uses a partial index only for a query that repeats its condition, so
// UNFINISHED_STATES and READY read as the indexes in schema.ts do (worker/test/org/query-plans.test.ts).
// Which tasks satisfy what waits for them is spec's to say (SATISFIED_STATES).
import { SATISFIED_STATES, type AttemptOutcome, type TaskState } from "@todospace/spec";
import type { FlowEvent } from "../analysis/flow.ts";
import { rulesThat } from "../analysis/rules.ts";

/** Work someone may be given or has: not in parts, nor finished. */
export const WORKABLE_STATES = ["open", "leased"] as const satisfies readonly TaskState[];
/** Work not done yet, each piece counted once: a decomposed task is counted as its parts. */
export const OUTSTANDING_STATES = ["reported", ...WORKABLE_STATES] as const satisfies readonly TaskState[];
/** Tasks that are not finished, whole ones included. */
export const UNFINISHED_STATES = [...OUTSTANDING_STATES, "decomposed"] as const satisfies readonly TaskState[];
/** An attempt that got nowhere: it counts against its worker, and towards a longer wait, alerts and what the rules add. */
export const BAD_ENDS = ["failed", "expired"] as const satisfies readonly AttemptOutcome[];
/** An attempt that did its task, or split it: its worker knows the task. */
const GOOD_ENDS = ["done", "decomposed"] as const satisfies readonly AttemptOutcome[];

/** What starts and ends the time a task is unfinished (worker/src/org/state.ts). */
const FLOW_EVENTS = ["task.reported", "task.reopened", "task.done", "task.cancelled"] as const satisfies readonly FlowEvent[];

export const isWorkable = (state: TaskState): boolean => WORKABLE_STATES.some((s) => s === state);
export const endedBadly = (outcome: AttemptOutcome | null): boolean => BAD_ENDS.some((o) => o === outcome);
export const endedWell = (outcome: AttemptOutcome | null): boolean => GOOD_ENDS.some((o) => o === outcome);

const quoted = (values: readonly string[]): string => values.map((v) => `'${v}'`).join(", ");

const of = (table: string): string => (table === "" ? "" : `${table}.`);

/** In SQL, whether a task is in a state, or in one of a set. A query that reads several tables names the one it means. */
export const stateIs = (state: TaskState, table = ""): string => `${of(table)}state = ${quoted([state])}`;
export const stateIn = (states: readonly TaskState[], table = ""): string => `${of(table)}state IN (${quoted(states)})`;
/** In SQL, whether a task no longer holds up what waits for it, or still does. */
export const satisfied = (table = ""): string => stateIn(SATISFIED_STATES, table);
export const unsatisfied = (table = ""): string => `${of(table)}state NOT IN (${quoted(SATISFIED_STATES)})`;
/** In SQL, whether an attempt ended so. */
export const outcomeIs = (outcome: AttemptOutcome, table = ""): string => `${of(table)}outcome = ${quoted([outcome])}`;
export const outcomeIn = (outcomes: readonly AttemptOutcome[], table = ""): string => `${of(table)}outcome IN (${quoted(outcomes)})`;

/** In SQL, whether a task was added by a rule whose tasks decide on another: whoever holds one may cancel that. */
export const DECIDES = `origin IN (${quoted(rulesThat((r) => r.decides))})`;

/** In SQL, whether an event is one of FLOW_EVENTS. */
export const inFlow = (table: string): string => `${of(table)}type IN (${quoted(FLOW_EVENTS)})`;

/** In SQL, whether an event is of one of them, found along the index of them all. */
export const flowIs = (type: FlowEvent, table: string): string => `${inFlow(table)} AND ${of(table)}type = ${quoted([type])}`;

/** In SQL, whether a task is open and waits for nothing: ready, once its start time has come. */
export const READY = `${stateIs("open")} AND unmet = 0`;
/** In SQL, whether a task's start time has come by then, a parameter or a number. */
export const startsBy = (then: string): string => `(not_before IS NULL OR not_before <= ${then})`;
