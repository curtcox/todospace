// The operations an organization's Durable Object runs, by name, typed from the operation list:
// every operation whose input names an organization has a handler here, or this does not compile.
import type { ErrorCode, InputOf, OrgOperationName, ReplyOf } from "@todospace/spec";
import { OPERATION_BY_NAME, SYSTEM_ACTOR, defined } from "@todospace/spec";
import { NO_LIMITS } from "../analysis/capabilities.ts";
import { ApiError } from "../errors.ts";
import type { KeyedRequest } from "../replay.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { expireLeases, heartbeat, nextExpiry, releaseLease } from "./leases.ts";
import { ackAlert, listAlerts, muteAlert, nextWatch, watchIfDue } from "./alerts.ts";
import { getAlertTopic, removeAlertTopic, setAlertTopic } from "./alert-topic.ts";
import { Kept, Waiting, type Answer } from "./answers.ts";
import { firstReply, keepReply } from "./replies.ts";
import { acceptTask, cancelTask, dependOn, dependOnOutside, editTask, reopenTask, stopDepending } from "./upkeep.ts";
import { blockReporter, listBlockedReporters, requireOwn, unblockReporter } from "./outsiders.ts";
import { nextLook, satisfyExternal } from "./outside.ts";
import { addNote, listAttempts, listNotes } from "./notes.ts";
import { afterBadEnd } from "./rules.ts";
import { addRepeats } from "./repeat.ts";
import { finishTask, reportDone, reportNeeded } from "./report.ts";
import { nextErasure } from "./erase.ts";
import { listEvents } from "./events.ts";
import { exportLists } from "./export.ts";
import { listInputs, listQuestions } from "./results.ts";
import { nextSnapshot } from "./audit.ts";
import { getContentStore, publishContent, removeContentStore, setContentStore } from "./content.ts";
import { listTasks, taskDetail } from "./views.ts";
import { listDigests, systemRun } from "./digest.ts";
import { getFlow } from "./flow.ts";
import { getForecast } from "./forecast.ts";
import { outstanding } from "./outstanding.ts";
import { searchTasks } from "./search.ts";
import { nextMessage } from "./telling.ts";
import { getWakeTopic, removeWakeTopic, setWakeTopic } from "./wake-topic.ts";
import { nextWaking } from "./waking.ts";
import { askForWork, myLeases } from "./work.ts";
import { listWorkers } from "./workers.ts";
import { getGraph, getWorker } from "./managers.ts";
import { explainTask, setPolicy } from "./explain.ts";
import { pauseOrganization, resumeOrganization } from "./pause.ts";
import { nextPage } from "./public.ts";
import { createQueue, listQueues, removeQueue } from "./queues.ts";
import { listCapabilities, removeCapability, setCapability } from "./vocabulary.ts";
import { policies } from "./policies.ts";
import { setBudget, usage } from "./money/budgets.ts";
import { chargeCall } from "./money/charging.ts";
import { nextSettling } from "./money/funds.ts";
import { nextRent, oweForAlarm } from "./money/owing.ts";

/** Each handler answers its operation's reply (spec/src/replies.ts), one that may wait for a better one, or a kept refusal. */
type OrgHandlers = { [N in OrgOperationName]: (db: OrgDb, call: OrgCall, input: InputOf<N>) => ReplyOf<N> | Waiting<ReplyOf<N>> | Kept };

const ORG_HANDLERS: OrgHandlers = {
  ask_for_work: (db, call, i) => {
    const reply = askForWork(db, call, i);
    return reply.outcome === "try_again_later" ? new Waiting(reply, i.wait_s ?? 0, reply.retry_after_s) : reply;
  },
  heartbeat: (db, call, i) => heartbeat(db, call, i.lease, i.fence, defined({ progress: i.progress, note: i.note })),
  release: (db, call, i) => releaseLease(db, call, i.lease, i.fence, i.reason),
  report_done: reportDone,
  finish_task: finishTask,
  report_needed: reportNeeded,
  list_questions: listQuestions,
  list_inputs: listInputs,
  accept_task: acceptTask,
  cancel_task: cancelTask,
  reopen_task: reopenTask,
  edit_task: editTask,
  add_edge: dependOn,
  remove_edge: stopDepending,
  add_external_edge: dependOnOutside,
  satisfy_external: satisfyExternal,
  add_note: addNote,
  list_notes: listNotes,
  list_attempts: listAttempts,
  list_my_leases: (db, call) => myLeases(db, call),
  list_tasks: listTasks,
  search_tasks: searchTasks,
  get_task: (db, call, i) => {
    requireOwn(db, call, i.task);
    return taskDetail(db, i.task, call.now);
  },
  get_outstanding: outstanding,
  get_flow: getFlow,
  forecast: getForecast,
  explain_task: (db, call, i) => explainTask(db, i.task, call.now),
  get_graph: getGraph,
  list_workers: listWorkers,
  get_worker: getWorker,
  list_events: listEvents,
  export_organization: exportLists,
  list_alerts: listAlerts,
  list_digests: listDigests,
  system_run: systemRun,
  ack_alert: ackAlert,
  mute_alert: muteAlert,
  get_alert_topic: (db) => getAlertTopic(db),
  set_alert_topic: setAlertTopic,
  remove_alert_topic: removeAlertTopic,
  get_wake_topic: (db) => getWakeTopic(db),
  set_wake_topic: setWakeTopic,
  remove_wake_topic: removeWakeTopic,
  publish_content: (db) => publishContent(db),
  get_content_store: (db) => getContentStore(db),
  set_content_store: setContentStore,
  remove_content_store: removeContentStore,
  list_policies: (db) => ({ policies: policies(db) }),
  set_policy: setPolicy,
  list_queues: (db) => listQueues(db),
  create_queue: createQueue,
  remove_queue: removeQueue,
  list_capabilities: (db) => listCapabilities(db),
  set_capability: setCapability,
  remove_capability: removeCapability,
  pause_organization: pauseOrganization,
  resume_organization: resumeOrganization,
  list_blocked_reporters: (db) => listBlockedReporters(db),
  block_reporter: blockReporter,
  unblock_reporter: unblockReporter,
  get_usage: usage,
  set_budget: setBudget,
};

/**
 * What crosses back to the Worker. A typed error is data here, since RPC keeps only an error's
 * message; values cross as JSON text, which is what the Worker sends on anyway.
 */
export type OrgReply =
  | { ok: true; json: string; wait?: { wait_s: number; recheck_s: number; ready?: string } }
  | { ok: false; error: { code: ErrorCode; message: string; detail_json: string }; kept?: true };

/** The organization's own row, written by its first call. */
export function ensureOrganization(db: OrgDb, call: OrgCall): void {
  db.run("INSERT OR IGNORE INTO organization (id, created_at, rent_from) VALUES (?, ?, ?)", call.org, call.now, call.payment?.payer == null || call.payment.outsider === true ? null : call.now);
}

/** When the object's alarm is next to run: when a lease expires, funds are to be settled, what is kept is to be charged for, it is time to look for what is wrong or at another organization's task, to see to a message about it, to wake idle workers or to make the page anyone may read, or the organization is to be erased. */
export function nextAlarm(db: OrgDb): number | null {
  const times = [nextExpiry(db), nextWatch(db), nextLook(db), nextSettling(db), nextRent(db), nextErasure(db), nextMessage(db), nextWaking(db), nextPage(db), nextSnapshot(db)].filter((t) => t !== null);
  return times.length === 0 ? null : Math.min(...times);
}

/** Its id, once a call has given it. */
export const organizationId = (db: OrgDb): string => db.one<{ id: string }>("SELECT id FROM organization")?.id ?? "";

/** A call by the system. */
export const asSystem = (db: OrgDb, now: number): OrgCall => ({ org: organizationId(db), actor: SYSTEM_ACTOR, credential: null, ...NO_LIMITS, now });

/** What the object's alarm does, as the system: expire leases past their time, and look for what is wrong. */
export function onAlarm(db: OrgDb, now: number): void {
  const call = asSystem(db, now);
  for (const { task_id } of expireLeases(db, call)) afterBadEnd(db, call, task_id);
  const foretold = watchIfDue(db, call);
  oweForAlarm(db, foretold ? [["forecast", 1]] : []);
}

/**
 * The one place the organization's handler types are erased, as the object receives a call over
 * RPC (which keeps no generics). Sound because the Worker's runner validated the input against
 * this operation's schema before forwarding it (worker/src/ops/org.ts).
 */
function dispatch(db: OrgDb, name: OrgOperationName, call: OrgCall, input: unknown): Answer {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the documented erasure point above
  const handler = ORG_HANDLERS[name] as (db: OrgDb, call: OrgCall, input: unknown) => Answer;
  return handler(db, call, input);
}

export type OrgRefusal = Extract<OrgReply, { ok: false }>;
export const refusal = (e: ApiError): OrgRefusal => ({ ok: false, error: { code: e.code, message: e.message, detail_json: JSON.stringify(e.detail) } });

/**
 * Run one operation to its reply. With an Idempotency-Key, a retry gets the first reply, and a
 * first call's is kept with its changes. Refusals are not kept, so they can be retried, nor is an
 * answer that may still wait: the caller is to ask again. What it costs is charged with its changes;
 * FundsShort is thrown when more must be drawn first.
 */
export function answer(db: OrgDb, name: OrgOperationName, call: OrgCall, input: unknown, keyed: KeyedRequest | null): OrgReply {
  try {
    const first = keyed && firstReply(db, call, name, keyed);
    if (first !== null) return { ok: true, json: first };
    const a = dispatch(db, name, call, input);
    if (a instanceof Kept) return { ...refusal(a.error), kept: true };
    if (!(a instanceof Waiting) && db.changing) addRepeats(db, call);
    chargeCall(db, call, OPERATION_BY_NAME.get(name)?.charge, a instanceof Waiting ? a.value : a);
    if (a instanceof Waiting) return { ok: true, json: JSON.stringify(a.value), wait: { wait_s: a.wait_s, recheck_s: a.recheck_s } };
    const json = JSON.stringify(a);
    if (keyed) keepReply(db, call, name, keyed, json);
    return { ok: true, json };
  } catch (e) {
    if (e instanceof ApiError) return refusal(e);
    throw e;
  }
}
