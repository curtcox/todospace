// Every operation todospace offers, defined once (PLAN §9). The Worker serves each as a REST route
// and (unless restOnly) as an MCP tool; the website registers the WebMCP-marked ones; the CLI and
// the OpenAPI document are generated from this list. The Worker's handler table is typed by
// OperationName, so an operation without a handler does not compile.
import type { Infer, JsonValue } from "./schema.ts";
import type { Operation } from "./operation.ts";
import { META_OPERATIONS } from "./operations/meta.ts";
import { DIRECTORY_OPERATIONS } from "./operations/directory.ts";
import { WORKER_OPERATIONS } from "./operations/worker.ts";
import { MANAGER_OPERATIONS } from "./operations/manager.ts";
import { ALERTS_OPERATIONS } from "./operations/alerts.ts";
import { CONTENT_OPERATIONS } from "./operations/content.ts";
import { OWNER_OPERATIONS } from "./operations/owner.ts";
import { MONEY_OPERATIONS } from "./operations/money.ts";

export { INVITATION_LIMITS } from "./operations/directory.ts";
export { KEPT_MONTHS } from "./operations/content.ts";
export { LIST_LIMITS } from "./operations/shared.ts";
export { SET_POLICY_INPUT } from "./operations/owner.ts";
export { FROM_OUTSIDERS, NEW_TASK, type NewTaskInput, type PartInput } from "./operations/new-task.ts";

export const OPERATIONS = [...META_OPERATIONS, ...DIRECTORY_OPERATIONS, ...WORKER_OPERATIONS, ...MANAGER_OPERATIONS, ...ALERTS_OPERATIONS, ...CONTENT_OPERATIONS, ...OWNER_OPERATIONS, ...MONEY_OPERATIONS] as const;

export type KnownOperation = (typeof OPERATIONS)[number];
export type OperationName = KnownOperation["name"];
/** The validated input of a named operation. */
export type InputOf<N extends OperationName> = Infer<Extract<KnownOperation, { name: N }>["input"]>;
type ReplySchemaOf<N extends OperationName> = Infer<Extract<KnownOperation, { name: N }>["reply"]>;

/** Every reply is JSON, which is what the REST surface sends: a reply schema that is not does not compile. */
type JsonReplies<T extends Record<OperationName, JsonValue>> = T;
export type Replies = JsonReplies<{ [N in OperationName]: ReplySchemaOf<N> }>;

/** What a named operation answers: JSON (Replies checks it), which Extract lets generic code see. */
export type ReplyOf<N extends OperationName> = Extract<ReplySchemaOf<N>, JsonValue>;

/** Operations its Durable Object serves (runsIn): their input names the organization. */
export type OrgOperationName = KnownOperation extends infer K ? (K extends { name: infer N; runsIn?: infer W } ? ("organization" extends W ? N : never) : never) : never;

export const OPERATION_BY_NAME: ReadonlyMap<string, Operation> = new Map(OPERATIONS.map((o) => [o.name, o]));
