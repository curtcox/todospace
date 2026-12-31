// What the Worker's Durable Objects answer to the rest of it, apart from the classes themselves
// (worker/src/durable/), which use the Env that names them.
import type { OrgOperationName, Sku, TaskState } from "@todospace/spec";
import type { WorkLimits } from "./analysis/capabilities.ts";
import type { ContentKey } from "./org/content.ts";
import type { OrgCall, Payment } from "./org/db.ts";
import type { Workers } from "./org/leases.ts";
import type { OrgRefusal, OrgReply } from "./org/ops.ts";
import type { Reservation } from "./providers/types.ts";
import type { KeyedRequest } from "./replay.ts";

/** One wait, among those its caller has. */
export interface Waiter {
  id: string;
  caller: string;
}

/** What a look in on an organization finds: it reads nothing, or next to it. */
export interface Look {
  /** Differs once work may have become ready, or someone may have lost their place. */
  ready: string;
  /** Its latest change: the last event but for heartbeats, which come and go all day. */
  change: number;
}

/** An organization (PLAN §6.1), named by its id. */
export interface OrgObject extends Rpc.DurableObjectBranded {
  run(name: OrgOperationName, call: OrgCall, input: unknown, dryRun: boolean, keyed?: KeyedRequest | null, waiter?: { id: string; last: boolean }): Promise<OrgReply>;
  /** Look whether anything has changed, for a wait (worker/src/ops/waiting.ts). Null for a caller with too many. */
  look(waiter: Waiter): Promise<Look | null>;
  /** The states of those of these tasks there are, for another organization whose member may read them. */
  statesOf(tasks: readonly string[]): Promise<Record<string, TaskState>>;
  revokeWorker(call: OrgCall, whose: Workers, allowed: WorkLimits): Promise<void>;
  /** Keep that a worker's credential was revoked, for the detectors. */
  noteRevoked(call: OrgCall, credential: string, worker: string): Promise<void>;
  /** Ask the directory then whether it is deleted, and if so erase everything. */
  eraseLater(call: OrgCall, at: number): Promise<void>;
  /** Anyone may see the organization: make the page they read then. Or, with null, only its members may. */
  show(call: OrgCall, at: number | null): Promise<void>;
  /** What the organization publishes at HashBin with; null where no owner has set a key. */
  contentStore(): Promise<ContentKey | null>;
  /** Keep that a caller published something there. */
  notePublished(call: OrgCall, cid: string, bytes: number): Promise<void>;
  /** Charge for something the Worker does for the organization, one unit if not told; answers the refusal if it cannot be paid for. */
  charge(payment: Payment, sku: Sku, units?: number): Promise<OrgRefusal | null>;
  /** Take the charge back: it came to nothing. */
  refund(payment: Payment, sku: Sku): Promise<void>;
}

/** An account that pays, named by its id in tally: the one place its meter is kept. */
export interface PayerObject extends Rpc.DurableObjectBranded {
  /** Null when tally cannot be asked: an error would lose its type on the way. */
  reserve(account: string, id: string, microdollars: number, atLeast: number): Promise<Reservation | null>;
  commit(account: string, id: string, microdollars: number): Promise<void>;
  /** What is left of its allowance for todospace; null if tally cannot say now. */
  allowance(account: string): Promise<number | null>;
}

/** Told at once: it stays until the operator does something. Or once it has lasted: a service elsewhere is often back by itself. */
export type Urgency = "at_once" | "if_it_lasts";

/** One of the instance's own faults (worker/src/faults.ts), in fixed words. */
export interface Fault {
  code: string;
  reason: string;
  /** What was being done: an operation's name, or a fixed phrase. */
  doing: string;
  urgency: Urgency;
  /** Cloudflare's id for the request, to find it in the logs. */
  request: string | null;
}

/** The instance's own faults, and when its operator was told of each. There is one. */
export interface FaultsObject extends Rpc.DurableObjectBranded {
  note(fault: Fault): Promise<void>;
}
