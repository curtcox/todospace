// What a worker may be given (PLAN §5.5, §7): the queues and the capabilities a caller is limited
// to. Capability names are compared as signatures hold them, so whatever their case.
import { capabilitiesOf, capabilitySignature } from "@todospace/spec";
import { allowsQueue, type QueueLimit } from "./queues.ts";

/** The capabilities an owner grants a member; null for any. None at all leaves the tasks that need nothing. */
export type CapabilityLimit = readonly string[] | null;

/** What someone may work on in an organization. */
export interface WorkLimits {
  queues: QueueLimit;
  capabilities: CapabilityLimit;
}

export const NO_LIMITS: WorkLimits = { queues: null, capabilities: null };
/** For someone who may not work there at all. */
export const NO_WORK: WorkLimits = { queues: [], capabilities: [] };

/** Those of the names the limit does not grant. */
export function notGranted(limit: CapabilityLimit, names: readonly string[]): string[] {
  if (limit === null) return [];
  const granted = capabilitiesOf(capabilitySignature(limit));
  return capabilitiesOf(capabilitySignature(names)).filter((n) => !granted.includes(n));
}

/** Whether someone with these limits may work on a task in the queue that needs these. */
export const allowsTask = (limits: WorkLimits, queue: string, needs: readonly string[]): boolean => allowsQueue(limits.queues, queue) && notGranted(limits.capabilities, needs).length === 0;
