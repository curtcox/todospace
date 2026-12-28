// Every operation's handler, by name. One its organization serves is passed on to its object as it is
// (worker/src/ops/org.ts), so what follows is only for the rest: typed from the operation list, an
// operation in spec/src/operations.ts without a handler, or a handler for the wrong input, does not
// compile (AGENTS.md: one operation list).
import { OPERATIONS, type KnownOperation, type OrgOperationName } from "@todospace/spec";
import * as billing from "./billing.ts";
import * as content from "./content.ts";
import * as directory from "./directory.ts";
import { get_sign_in, whoami } from "./meta.ts";
import { forwarded } from "./org.ts";
import { set_alert_topic, set_wake_topic } from "./topics.ts";
import { eraseHandlers, type ErasedHandlers, type HandlersFor } from "./types.ts";

/** Operations their organization serves to which the Worker adds something: each must have its own handler. */
type AddedTo = "export_organization" | "get_usage" | "set_budget" | "set_alert_topic" | "set_wake_topic" | "publish_content" | "set_content_store";
type OwnOperation = Exclude<KnownOperation, { name: Exclude<OrgOperationName, AddedTo> }>;

const OWN: HandlersFor<OwnOperation> = { whoami, get_sign_in, ...directory, ...billing, set_alert_topic, set_wake_topic, ...content };

export const HANDLERS: ErasedHandlers = {
  ...Object.fromEntries(OPERATIONS.flatMap((o) => ("runsIn" in o && o.runsIn === "organization" ? [[o.name, forwarded(o.name)] as const] : []))),
  ...eraseHandlers<OwnOperation>(OWN),
};
