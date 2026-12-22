// Every operation in the list is a command (PLAN §8.4): its input fields are flags, checked
// against its schema here before anything is sent, and its reply is printed as JSON.
import { IDEMPOTENCY_ARGUMENT, LOCALDEV_SCHEME, OPERATIONS, ORGANIZATION_FIELD, TodospaceError, createClient, explain, isRecord, keysOf, validate, type JsonSchema, type Operation, type OperationName, type ReportOutcome, type SchemaProblem, type TodospaceClient } from "@todospace/spec";
import { flagName, parseFlags } from "./flags.ts";
import type { Io } from "./io.ts";

/** Where the CLI finds its instance, who it calls as, and the organization it works in by default. */
export const ENV = { url: "TODOSPACE_URL", as: "TODOSPACE_AS", organization: "TODOSPACE_ORG" } as const;

/** Flags every operation takes, beside its own fields. */
const GLOBAL_FLAGS = {
  url: `The instance's address (default $${ENV.url})`,
  as: `Call as this name, in local mode (default $${ENV.as}); DBA sign-in comes with ^dba`,
  input: "The whole input as JSON; flags add to it",
  json: "Print the reply on one line",
  dry_run: "Say what it would do, and do nothing",
  [IDEMPOTENCY_ARGUMENT]: "Retries with the same key get the first reply",
} as const;
export type GlobalFlag = keyof typeof GLOBAL_FLAGS;
const isGlobalFlag = (k: string): k is GlobalFlag => k in GLOBAL_FLAGS;

/** Short names for the commands used most. */
export const ALIASES: Readonly<Record<string, { op: OperationName; defaults?: Record<string, unknown> }>> = {
  ask: { op: "ask_for_work" },
  done: { op: "report_done", defaults: { outcome: "done" satisfies ReportOutcome } },
  report: { op: "report_needed" },
  leases: { op: "list_my_leases" },
  tasks: { op: "list_tasks" },
  task: { op: "get_task" },
  outstanding: { op: "get_outstanding" },
  orgs: { op: "list_my_organizations" },
};

/** The operation a command names: an alias, or the operation's name with dashes or underscores. */
export function commandOperation(command: string): { op: Operation; defaults: Record<string, unknown> } | null {
  const alias = ALIASES[command];
  const name = alias?.op ?? command.replaceAll("-", "_");
  const op = OPERATIONS.find((o) => o.name === name);
  return op ? { op, defaults: alias?.defaults ?? {} } : null;
}

/** A field's schema, in a plain object or in a tagged one (whose properties list every variant's). */
const fieldOf = (op: Operation, field: string): JsonSchema | undefined => op.input.properties?.[field];

/** JSON for fields holding objects or lists of them; text for the rest, which validation reads as the schema says. */
function flagValue(schema: JsonSchema, field: string, text: string | true): unknown {
  if (text === true) {
    if (schema.type === "boolean") return true;
    throw new Error(`--${flagName(field)} needs a value`);
  }
  if (schema.type === "object" || (schema.type === "array" && schema.items?.type === "object")) return readJson(`--${flagName(field)}`, text);
  return text;
}

function readJson(what: string, text: string): unknown {
  try {
    const v: unknown = JSON.parse(text);
    return v;
  } catch {
    throw new Error(`${what} is not JSON: ${text}`);
  }
}

/** The instance the flags or environment name, and the headers that say who is calling. */
export function instanceFrom(flags: Map<string, string | true>, io: Io): { url: string; headers: Record<string, string> } {
  const env = io.env ?? {};
  const url = flags.get("url" satisfies GlobalFlag) ?? env[ENV.url];
  if (typeof url !== "string" || url === "") throw new Error(`Set ${ENV.url}, or pass --url, to say which instance to call`);
  const as = flags.get("as" satisfies GlobalFlag) ?? env[ENV.as];
  return { url, headers: typeof as === "string" && as !== "" ? { authorization: `${LOCALDEV_SCHEME} ${as}` } : {} };
}

/** A client for the instance the flags or environment name. */
export function connect(flags: Map<string, string | true>, io: Io): TodospaceClient {
  const { url, headers } = instanceFrom(flags, io);
  return createClient({ baseUrl: url, headers, ...(io.fetch ? { fetch: io.fetch } : {}) });
}

/** Refuse input its operation's schema does not allow, naming each field as its flag. */
export function requireValid(op: Operation, problems: readonly SchemaProblem[]): void {
  if (problems.length > 0) throw new Error(`${op.name}: ${problems.map((p) => `${flagName(p.path)} ${p.message}`).join("; ")}`);
}

/** The input an operation command's flags give, checked against its schema. */
function inputFrom(op: Operation, flags: Map<string, string | true>, io: Io, defaults: Record<string, unknown> = {}): Record<string, unknown> {
  const given = flags.get("input");
  const base = typeof given === "string" ? readJson("--input", given) : {};
  if (!isRecord(base)) throw new Error("--input must be a JSON object");
  const raw: Record<string, unknown> = { ...defaults, ...base };
  const organization = io.env?.[ENV.organization];
  if (fieldOf(op, ORGANIZATION_FIELD) && organization) raw[ORGANIZATION_FIELD] ??= organization;
  for (const [field, text] of flags) {
    if (isGlobalFlag(field)) continue;
    const schema = fieldOf(op, field);
    if (!schema) throw new Error(`${op.name} has no --${flagName(field)}: see todospace help ${op.name}`);
    raw[field] = flagValue(schema, field, text);
  }
  const { value, problems } = validate(op.input, raw, { coerce: true });
  requireValid(op, problems);
  if (!isRecord(value)) throw new Error(`${op.name}'s input is not an object`);
  return value;
}

/** Run an operation command. Exit 0 on a reply, 1 when the server refuses, 2 for bad flags. */
export async function callCommand(op: Operation, argv: readonly string[], io: Io, defaults: Record<string, unknown> = {}): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const stray = positional[0] ?? command[0];
  if (stray !== undefined) {
    io.err(`${op.name} takes only flags, not ${stray}: see todospace help ${op.name}`);
    return 2;
  }
  let input: Record<string, unknown>;
  let client: TodospaceClient;
  try {
    input = inputFrom(op, flags, io, defaults);
    client = connect(flags, io);
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const key = flags.get(IDEMPOTENCY_ARGUMENT);
  try {
    const reply = await client.send(op, input, { dryRun: flags.has("dry_run"), ...(typeof key === "string" ? { idempotencyKey: key } : {}) });
    io.out(flags.has("json") ? JSON.stringify(reply) : JSON.stringify(reply, null, 2));
    return 0;
  } catch (e) {
    io.err(refusal(e));
    return 1;
  }
}

/** What went wrong, in a line, after the server's code if it refused. */
export const refusal = (e: unknown): string => (e instanceof TodospaceError ? `${e.code}: ${explain(e)}` : explain(e));

/** Help for one operation: what it does, and its flags. */
export function operationHelp(op: Operation): string[] {
  const alias = keysOf(ALIASES).find((a) => ALIASES[a]?.op === op.name);
  const required = new Set(op.input.required ?? []);
  const fields = Object.entries(op.input.properties ?? {}).map(([field, schema]) => {
    const kind = schema.enum ? schema.enum.join("|") : schema.type === "array" && schema.items?.type !== "object" ? "a,b" : schema.type === "object" || schema.type === "array" ? "json" : (schema.type ?? "value");
    const notes = [required.has(field) ? "required" : "", schema.description ?? "", field === ORGANIZATION_FIELD ? `default $${ENV.organization}` : ""].filter(Boolean).join(". ");
    return `  --${flagName(field)} <${kind}>${notes ? `  ${notes}` : ""}`;
  });
  return [
    `todospace ${flagName(op.name)}${alias ? ` (or ${alias})` : ""}: ${op.summary}`,
    `  ${op.method} ${op.path}${op.scope ? `, needs ${op.scope}` : ""}`,
    ...fields,
    ...Object.entries(GLOBAL_FLAGS).map(([f, d]) => `  --${flagName(f)}  ${d}`),
  ];
}
