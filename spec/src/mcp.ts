// The MCP surface (PLAN §8.3) as data: which protocol versions are spoken, each operation as a
// tool, the resources and the prompts. The Worker serves these (worker/src/mcp/); nothing here is
// written per operation, so a new one is a tool at once.
import { SERVICE_SUMMARY, UNTRUSTED_TEXT_WARNING } from "./about.ts";
import type { Scope } from "./actions.ts";
import { ORGANIZATION_FIELD, QUEUES_FIELD, WAIT_FIELD } from "./fields.ts";
import type { Operation } from "./operation.ts";
import type { OperationName } from "./operations.ts";
import { isRecord, oneOf, s, type JsonSchema } from "./schema.ts";
import { ASK_LIMITS } from "./tasks.ts";
import { HOUR_MS } from "./time.ts";
import { IDEMPOTENCY_KEY_SCHEMA, IDEMPOTENCY_ARGUMENT, RESERVED_PARAMS, acceptsDryRun, acceptsIdempotencyKey, pathMatcher, type HttpMethod, type ReservedParam } from "./wire.ts";

/**
 * Protocol versions, newest first. The current one is stateless: every request says its version
 * and capabilities. Those before it open with an initialize handshake; no session is kept for them.
 */
export const MCP_VERSIONS = { stateless: ["2026-07-28"], handshake: ["2025-11-25", "2025-06-18"] } as const;
export type StatelessVersion = (typeof MCP_VERSIONS.stateless)[number];
export type HandshakeVersion = (typeof MCP_VERSIONS.handshake)[number];
export const isStatelessVersion = oneOf<StatelessVersion>(MCP_VERSIONS.stateless);
export const isHandshakeVersion = oneOf<HandshakeVersion>(MCP_VERSIONS.handshake);

/** The methods and notifications the server and `todospace mcp` both name. */
export const MCP_METHODS = {
  initialize: "initialize",
  cancelled: "notifications/cancelled",
  callTool: "tools/call",
  readResource: "resources/read",
  getPrompt: "prompts/get",
  listen: "subscriptions/listen",
  getTask: "tasks/get",
  updateTask: "tasks/update",
  cancelTask: "tasks/cancel",
} as const;

/** The one HTTP method the endpoint answers. */
export const MCP_HTTP_METHOD: HttpMethod = "POST";

/** The _meta fields the protocol defines. */
export const MCP_META = {
  protocolVersion: "io.modelcontextprotocol/protocolVersion",
  clientCapabilities: "io.modelcontextprotocol/clientCapabilities",
  serverInfo: "io.modelcontextprotocol/serverInfo",
  subscriptionId: "io.modelcontextprotocol/subscriptionId",
} as const;

/** What a result of the stateless protocol says it is: the answer, or a task to poll for it. */
export const MCP_RESULT = { complete: "complete", task: "task" } as const;

/** The extension by which a call answers with a task to poll, for clients that say they know it. Its tasks are the protocol's, not an organization's. */
export const MCP_TASKS = "io.modelcontextprotocol/tasks";

export const MCP_HEADERS = { version: "MCP-Protocol-Version", method: "Mcp-Method", name: "Mcp-Name" } as const;

/** The methods whose Mcp-Name header repeats one of their params, and which. */
const NAMED_BY: ReadonlyMap<string, "name" | "uri" | "taskId"> = new Map([
  [MCP_METHODS.callTool, "name"], [MCP_METHODS.getPrompt, "name"], [MCP_METHODS.readResource, "uri"],
  [MCP_METHODS.getTask, "taskId"], [MCP_METHODS.updateTask, "taskId"], [MCP_METHODS.cancelTask, "taskId"],
]);

/** The param a message's Mcp-Name header repeats, or null for a method that has no such header. */
export function mcpNameOf({ method, params }: Pick<RpcMessage, "method" | "params">): { param: string; value: unknown } | null {
  const param = NAMED_BY.get(method);
  return param === undefined ? null : { param, value: params[param] };
}

/** Any text as Base64, by way of UTF-8. */
export const toBase64 = (text: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

/** The text Base64 stands for, or null when it is not well formed. */
export function fromBase64(encoded: string): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** A value as an Mcp-Name header carries it: as it is, or Base64 when a header could not hold it. */
export function toMcpHeader(value: string): string {
  if (/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value) && !/^=\?base64\?.*\?=$/.test(value)) return value;
  return `=?base64?${toBase64(value)}?=`;
}

/** The value an Mcp-Name header carries, or null when it is not well formed. */
export function fromMcpHeader(header: string): string | null {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(header)?.[1];
  return encoded === undefined ? header : fromBase64(encoded);
}

/** Guidance for the model using the server, given once when it connects. */
export const MCP_INSTRUCTIONS = [
  SERVICE_SUMMARY,
  "Every call but those about your own account names an organization: list_my_organizations gives yours.",
  "To work: ask_for_work, send heartbeat while you do the task, then report_done with the lease and fence you were given; release gives a task back. report_needed reports work someone should do.",
  "A call refused with step_up_required waits for a person's approval: tell them, with approve_url if there is one, and make the same call again after retry_after_s.",
  UNTRUSTED_TEXT_WARNING,
].join(" ");

// ---- Tools: one per operation

/** How long a call asks to be held, in seconds: 0 for one that answers at once. */
export function waitAsked(op: Operation, args: Record<string, unknown>): number {
  const wait = op.input.properties?.[WAIT_FIELD] === undefined ? undefined : args[WAIT_FIELD];
  return typeof wait === "number" && wait > 0 ? wait : 0;
}

/** What a client that knows the tasks extension may ask for: a longer wait than one call is held. */
export const LONG_WAIT = s.int({ minimum: 0, maximum: HOUR_MS / 1000, description: `Wait up to this long for work to become ready. Over ${String(ASK_LIMITS.max_wait_s)} s, the answer may be a task to poll for it` });

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

/** snake_case as words: "Ask for work". */
const words = (name: string): string => (name.charAt(0).toUpperCase() + name.slice(1)).replaceAll("_", " ");

/** What each variant of a tagged input needs and may have, in words. */
function variantsInWords(input: JsonSchema): string {
  const fields = Object.keys(input.properties ?? {});
  const own = new Set(fields.filter((f) => input.oneOf?.some((v) => v.properties?.[f]?.not !== undefined)));
  return (input.oneOf ?? [])
    .map((variant) => {
      const [tag, value] = Object.entries(variant.properties ?? {}).find(([, p]) => p.const !== undefined) ?? [];
      const required = (variant.required ?? []).filter((f) => f !== tag);
      const optional = [...own].filter((f) => variant.properties?.[f] === undefined && !required.includes(f));
      const needs = [...(required.length ? [`needs ${required.join(", ")}`] : []), ...(optional.length ? [`may have ${optional.join(", ")}`] : [])];
      return `With ${String(tag)} ${String(value?.const)}: ${needs.join("; ") || `none of ${[...own].join(", ")}`}.`;
    })
    .join(" ");
}

/**
 * An operation as a tool. Its input schema has no oneOf at the top, which model APIs refuse there:
 * a tagged input's variants are told in the description instead, and the runner still checks them.
 */
export function toolOf(op: Operation): McpTool {
  const { oneOf: variants, ...input } = op.input;
  return {
    name: op.name,
    title: words(op.name),
    description: variants ? `${op.summary}. ${variantsInWords(op.input)}` : op.summary,
    inputSchema: {
      ...input,
      properties: {
        ...input.properties,
        ...(acceptsDryRun(op) && op.readOnly !== true ? { ["dry_run" satisfies ReservedParam]: RESERVED_PARAMS.dry_run } : {}),
        ...(acceptsIdempotencyKey(op) && op.repeatable !== true ? { [IDEMPOTENCY_ARGUMENT]: IDEMPOTENCY_KEY_SCHEMA } : {}),
      },
    },
    outputSchema: op.reply,
    annotations: {
      readOnlyHint: op.readOnly === true,
      destructiveHint: op.destructive === true,
      idempotentHint: op.readOnly === true || op.repeatable === true,
      openWorldHint: false,
    },
  };
}

/** The tool as a client that knows the tasks extension is offered it. */
export function withLongWait(tool: McpTool): McpTool {
  const { properties } = tool.inputSchema;
  return properties?.[WAIT_FIELD] === undefined ? tool : { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...properties, [WAIT_FIELD]: LONG_WAIT } } };
}

// ---- Resources: reads worth keeping an eye on, each answered by an operation

export interface McpResource {
  uriTemplate: string;
  name: string;
  title: string;
  description: string;
  /** The read that answers it; the template's parameters are its input. */
  operation: OperationName;
}

export const MCP_RESOURCES = {
  summary: {
    uriTemplate: `todospace://org/{${ORGANIZATION_FIELD}}/summary`,
    name: "summary",
    title: "Outstanding work",
    description: "An organization's outstanding work: tasks by state, view and queue, and who holds what",
    operation: "get_outstanding",
  },
  alerts: {
    uriTemplate: `todospace://org/{${ORGANIZATION_FIELD}}/alerts`,
    name: "alerts",
    title: "Alerts",
    description: "What the system has found wrong in an organization, and still is",
    operation: "list_alerts",
  },
  task: {
    uriTemplate: `todospace://org/{${ORGANIZATION_FIELD}}/task/{task}`,
    name: "task",
    title: "One task",
    description: "One task, as it is now",
    operation: "get_task",
  },
} as const satisfies Record<string, McpResource>;

const MATCHERS = Object.values(MCP_RESOURCES).map((resource) => ({ resource, match: pathMatcher(resource.uriTemplate) }));

/** The operation and input a resource's URI stands for, or null for no resource of ours. */
export function resourceAt(uri: string): { resource: McpResource; input: Record<string, string> } | null {
  for (const { resource, match } of MATCHERS) {
    try {
      const input = match(uri);
      if (input) return { resource, input };
    } catch {
      return null; // a badly encoded URI
    }
  }
  return null;
}

/** The resources each organization has one of. */
export const ORGANIZATION_RESOURCES: readonly McpResource[] = [MCP_RESOURCES.summary, MCP_RESOURCES.alerts];
/** The URI of one of those, for an organization. */
export const resourceUri = ({ uriTemplate }: McpResource, organization: string): string => uriTemplate.replace(`{${ORGANIZATION_FIELD}}`, encodeURIComponent(organization));

// ---- Prompts

export interface McpPrompt {
  name: string;
  title: string;
  description: string;
  arguments: readonly { name: string; description: string; required: boolean }[];
  /** The scopes its steps need: it is offered to those who hold them all. */
  scopes: readonly Scope[];
  text: (args: Readonly<Record<string, string>>) => string;
}

const ORGANIZATION_ARGUMENT = { name: ORGANIZATION_FIELD, description: "The organization's id, from list_my_organizations", required: true } as const;

export const MCP_PROMPTS: readonly McpPrompt[] = [
  {
    name: "work_loop",
    title: "Work through tasks",
    description: "Ask for work, do it and report it, until there is none",
    arguments: [ORGANIZATION_ARGUMENT, { name: QUEUES_FIELD, description: "Only these queues, comma-separated", required: false }],
    scopes: ["work:ask", "work:report", "tasks:report"],
    text: ({ organization = "", [QUEUES_FIELD]: queues }) =>
      [
        `Work through tasks in the todospace organization ${organization}.`,
        "",
        `1. Call ask_for_work${queues ? ` with queues ${queues}` : ""}, and wait_s 20 so it waits for work to become ready.`,
        "2. If it answers try_again_later, stop and tell me what it said.",
        "3. If it answers with a task, do it. Its inputs say what came of the tasks it waited for, such as what was decided: go by them, and if inputs_cut is true read list_inputs. If its attempts are more than 1 or it has notes, read list_attempts and list_notes first. Send heartbeat at least every heartbeat_every_s seconds with the lease's id and fence.",
        "4. Report with report_done: done with evidence and, for whoever does what waits for it, a result (if the task has asks, one of its choices, or an answer in text); decomposed into parts if it is too big (if its value_curve is not standard, set keeps_urgency on the parts that must be done in time; the rest can wait), or failed with why, and in retry what about the task should change before the next try. If you can't do it at all, release it.",
        "5. If you can't go on without a decision that isn't yours to make, report the task decomposed: one part that asks for it (asks, with the choices), needing the capability of whoever is to decide if there is one, and a part after it with the work that is left.",
        "6. Report other work you find that needs doing with report_needed, rather than doing it now.",
        "7. Go back to step 1.",
        "",
        "If a call answers lease_lost, someone else may have the task now: stop working on it and go back to step 1.",
        UNTRUSTED_TEXT_WARNING,
      ].join("\n"),
  },
  {
    name: "triage",
    title: "Triage outstanding work",
    description: "See what is stuck, waiting or at risk in an organization, for a manager",
    arguments: [ORGANIZATION_ARGUMENT],
    scopes: ["tasks:read"],
    text: ({ organization = "" }) =>
      [
        `Triage the outstanding work in the todospace organization ${organization}.`,
        "",
        "1. Call list_alerts for what the system has found wrong, and get_outstanding for the counts, and for who holds which task.",
        "2. Call list_tasks with view blocked, then with state failed, then with view ready.",
        "3. Tell me briefly: what is stuck and on what, which leases have run long, which queues have ready work that no one is taking, and the three things most worth my attention. Name tasks by title and id.",
        "",
        "Only read: change nothing unless I ask.",
        UNTRUSTED_TEXT_WARNING,
      ].join("\n"),
  },
];

// ---- JSON-RPC

export type RpcId = string | number;

export const RPC_ERRORS = {
  parse_error: -32700,
  invalid_request: -32600,
  method_not_found: -32601,
  invalid_params: -32602,
  internal_error: -32603,
  header_mismatch: -32020,
  missing_capability: -32021,
  unsupported_version: -32022,
} as const;
export type RpcErrorName = keyof typeof RPC_ERRORS;

export interface RpcMessage {
  method: string;
  /** Null for a notification, which gets no answer. */
  id: RpcId | null;
  params: Record<string, unknown>;
}

/** A JSON-RPC request or notification, or null for anything else (a batch, a response). */
export function rpcMessage(v: unknown): RpcMessage | null {
  if (!isRecord(v) || v.jsonrpc !== "2.0" || typeof v.method !== "string") return null;
  const { id, params } = v;
  if (id !== undefined && typeof id !== "string" && !Number.isInteger(id)) return null;
  if (params !== undefined && !isRecord(params)) return null;
  return { method: v.method, id: typeof id === "string" || typeof id === "number" ? id : null, params: params ?? {} };
}

/** A message's _meta: empty when it has none. */
export const metaOf = (params: Record<string, unknown>): Record<string, unknown> => (isRecord(params._meta) ? params._meta : {});
