// What owners set: policies, queues, capabilities, and whether work is given out.
import { CAPABILITY_NAME, PRINCIPAL_ID, queueName } from "../fields.ts";
import { POLICY_DEFAULTS } from "../policies.ts";
import { type Infer, keysOf, s } from "../schema.ts";
import { SYSTEM_RULES } from "../tasks.ts";
import { FINDING_VIEW } from "./alerts.ts";
import { PAUSED, TASK_NAME } from "./shared.ts";

const POLICY_FIELDS = {
  kind: s.enum(keysOf(POLICY_DEFAULTS)),
  version: s.int({ minimum: 0, description: "0 for the defaults, which hold until a policy is set" }),
  settings: s.record(s.num()),
  set_by: s.nullable(PRINCIPAL_ID),
  set_at: s.nullable(s.time()),
};
/** One version of a policy. */
export const POLICY = s.obj(POLICY_FIELDS);
export type PolicyView = Infer<typeof POLICY>;

export const POLICIES_REPLY = s.obj({ policies: s.arr(POLICY) });

export const SET_POLICY_REPLY = s.obj({
  ...POLICY_FIELDS,
  first: s.arr(s.obj({ ...TASK_NAME, why: s.str() }), { description: "For scoring: the tasks that are ready now, in their order under this policy, the first 20" }),
  would_alert: s.arr(FINDING_VIEW, { description: "For detector: what these settings find wrong now" }),
  would_add: s.arr(s.obj({ ...TASK_NAME, rule: s.enum(SYSTEM_RULES) }), { description: "For rule: the unfinished tasks it would add one about as they are, had it held all along, at most 20 for each rule. It adds them only as tasks are reported, fail or are done from now on" }),
});

/** A queue the organization has declared. */
export const QUEUE_VIEW = s.obj({ queue: queueName(), description: s.nullable(s.str()), needs_approval: s.bool({ description: "Whether finishing a task here, or moving it out, needs a fresh approval from the person behind the credential" }), outsiders: s.bool({ description: "Whether people who are no members may report work here while the organization is public" }), declared_by: PRINCIPAL_ID, declared_at: s.time() });
export type QueueView = Infer<typeof QUEUE_VIEW>;
export const QUEUES_REPLY = s.obj({ queues: s.arr(QUEUE_VIEW, { description: "By name; none while any name will do" }) });
export const REMOVE_QUEUE_REPLY = s.obj({ removed: queueName() });

export const ONLY_MEMBERS = s.nullable(s.arr(PRINCIPAL_ID), { description: "The only members who may offer it, or do what needs it; null for any" });
/** A capability an organization has declared (PLAN §5.5). */
export const CAPABILITY_VIEW = s.obj({
  capability: CAPABILITY_NAME,
  also_called: s.arr(CAPABILITY_NAME, { description: "Other names for the same" }),
  implies: s.arr(CAPABILITY_NAME, { description: "What whoever can do it can do too" }),
  people_only: s.bool({ description: "Whether only a person may offer it, or do what needs it" }),
  only_members: ONLY_MEMBERS,
  declared_by: PRINCIPAL_ID,
  declared_at: s.time(),
});
export type CapabilityView = Infer<typeof CAPABILITY_VIEW>;
export const CAPABILITIES_REPLY = s.obj({ capabilities: s.arr(CAPABILITY_VIEW, { description: "By name. A name not declared means only itself" }) });
export const REMOVE_CAPABILITY_REPLY = s.obj({ removed: CAPABILITY_NAME });
/** Someone who may not report work to a public organization (PLAN §2.5). */
export const BLOCKED_REPORTER = s.obj({ reporter: PRINCIPAL_ID, reason: s.nullable(s.str()), blocked_by: PRINCIPAL_ID, blocked_at: s.time() });
export type BlockedReporter = Infer<typeof BLOCKED_REPORTER>;
export const BLOCKED_REPORTERS_REPLY = s.obj({ blocked: s.arr(BLOCKED_REPORTER, { description: "By their ids" }) });
export const UNBLOCK_REPORTER_REPLY = s.obj({ unblocked: PRINCIPAL_ID });
export const PAUSE_REPLY = s.obj({ paused: PAUSED });
export type PauseReply = Infer<typeof PAUSE_REPLY>;
