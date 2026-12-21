// The operations an organization's Durable Object runs, by name, typed from the operation list:
// every operation whose input names an organization has a handler here, or this does not compile.
import type { ErrorCode, InputOf, OrgOperationName, ReplyOf } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { expireLeases, heartbeat, releaseLease } from "./leases.ts";
import { Kept, Waiting, type Answer } from "./answers.ts";
import { reportDone, reportNeeded } from "./report.ts";
import { listTasks, myLeases, outstanding } from "./views.ts";
import { askForWork } from "./work.ts";

/** Each handler answers its operation's reply (spec/src/replies.ts), one that may wait for a better one, or a kept refusal. */
type OrgHandlers = { [N in OrgOperationName]: (db: OrgDb, call: OrgCall, input: InputOf<N>) => ReplyOf<N> | Waiting<ReplyOf<N>> | Kept };

const ORG_HANDLERS: OrgHandlers = {
  ask_for_work: (db, call, i) => {
    const reply = askForWork(db, call, i);
    return reply.outcome === "try_again_later" ? new Waiting(reply, i.wait_s ?? 0, reply.retry_after_s) : reply;
  },
  heartbeat: (db, call, i) => heartbeat(db, call, i.lease, i.fence, { ...(i.progress !== undefined ? { progress: i.progress } : {}), ...(i.note !== undefined ? { note: i.note } : {}) }),
  release: (db, call, i) => releaseLease(db, call, i.lease, i.fence, i.reason),
  report_done: reportDone,
  report_needed: reportNeeded,
  list_my_leases: (db, call) => myLeases(db, call),
  list_tasks: listTasks,
  get_outstanding: (db, call) => outstanding(db, call),
};

/**
 * What crosses back to the Worker. A typed error is data here, since RPC keeps only an error's
 * message; values cross as JSON text, which is what the Worker sends on anyway.
 */
export type OrgReply =
  | { ok: true; json: string; wait?: { wait_s: number; recheck_s: number } }
  | { ok: false; error: { code: ErrorCode; message: string; detail_json: string }; kept?: true };

/** The organization's own row, written by its first call. */
export function ensureOrganization(db: OrgDb, call: OrgCall): void {
  db.run("INSERT OR IGNORE INTO organization (id, created_at) VALUES (?, ?)", call.org, call.now);
}

/** What the object's alarm does: expire leases past their time, as the system. */
export function onAlarm(db: OrgDb, now: number): void {
  const org = db.one<{ id: string }>("SELECT id FROM organization")?.id ?? "";
  expireLeases(db, { org, actor: "system", now });
}

/**
 * The one place the organization's handler types are erased, as the object receives a call over
 * RPC (which keeps no generics). Sound because the Worker's runner validated the input against
 * this operation's schema before forwarding it (worker/src/ops/org.ts).
 */
export function dispatch(db: OrgDb, name: OrgOperationName, call: OrgCall, input: unknown): Answer {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the documented erasure point above
  const handler = ORG_HANDLERS[name] as (db: OrgDb, call: OrgCall, input: unknown) => Answer;
  return handler(db, call, input);
}

const refusal = (e: ApiError): Extract<OrgReply, { ok: false }> => ({ ok: false, error: { code: e.code, message: e.message, detail_json: JSON.stringify(e.detail) } });

export function toReply(f: () => Answer): OrgReply {
  try {
    const a = f();
    if (a instanceof Kept) return { ...refusal(a.error), kept: true };
    if (a instanceof Waiting) return { ok: true, json: JSON.stringify(a.value), wait: { wait_s: a.wait_s, recheck_s: a.recheck_s } };
    return { ok: true, json: JSON.stringify(a) };
  } catch (e) {
    if (e instanceof ApiError) return refusal(e);
    throw e;
  }
}
