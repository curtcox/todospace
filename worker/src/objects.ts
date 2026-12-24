// What the Worker's Durable Objects answer to the rest of it, apart from the classes themselves
// (worker/src/durable/), which use the Env that names them.
import type { OrgOperationName, Sku } from "@todospace/spec";
import type { WorkLimits } from "./analysis/capabilities.ts";
import type { OrgCall, Payment } from "./org/db.ts";
import type { Workers } from "./org/leases.ts";
import type { OrgRefusal, OrgReply } from "./org/ops.ts";
import type { Reservation } from "./providers/types.ts";
import type { KeyedRequest } from "./replay.ts";

/** An organization (PLAN §6.1), named by its id. */
export interface OrgObject extends Rpc.DurableObjectBranded {
  run(name: OrgOperationName, call: OrgCall, input: unknown, dryRun: boolean, keyed?: KeyedRequest | null): Promise<OrgReply>;
  changes(caller: string, since: number, wait_ms: number, payment: Payment): Promise<number | null>;
  revokeWorker(call: OrgCall, whose: Workers, allowed: WorkLimits): Promise<void>;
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
