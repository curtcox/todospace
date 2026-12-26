// Every operation in the list is a command (PLAN §8.4): its input fields are flags, checked
// against its schema here before anything is sent, and its reply is printed as JSON.
import { IDEMPOTENCY_ARGUMENT, LOCALDEV_SCHEME, OPERATIONS, ORGANIZATION_FIELD, TodospaceError, createClient, explain, fieldOf, isRecord, keysOf, signedHeaders, unlessNull, validate, defined, type Approval, type CallOptions, type JsonSchema, type Operation, type OperationName, type ReportOutcome, type SchemaProblem, type TodospaceClient } from "@todospace/spec";
import { bareFlag, flagName, parseFlags, textFlag } from "./flags.ts";
import type { Io } from "./io.ts";

/** Where the CLI finds its instance, who it calls as, and the organization it works in by default. */
export const ENV = { url: "TODOSPACE_URL", as: "TODOSPACE_AS", token: "TODOSPACE_TOKEN", dba: "TODOSPACE_DBA", organization: "TODOSPACE_ORG", wakeToken: "TODOSPACE_WAKE_TOKEN", wakeUrl: "TODOSPACE_WAKE_URL" } as const;

/** Flags every operation takes, beside its own fields. */
const GLOBAL_FLAGS = {
  url: `The instance's address (default $${ENV.url})`,
  dba: `Sign each call with this profile of the dba CLI, "default" being its own default (default $${ENV.dba}; without one, a bearer token in $${ENV.token} is sent)`,
  as: `Call as this name, in local mode (default $${ENV.as})`,
  input: "The whole input as JSON; flags add to it",
  json: "Print the reply on one line",
  dry_run: "Say what it would do, and do nothing",
  [IDEMPOTENCY_ARGUMENT]: "Retries with the same key get the first reply",
} as const;
export type GlobalFlag = keyof typeof GLOBAL_FLAGS;
const isGlobalFlag = (k: string): k is GlobalFlag => Object.hasOwn(GLOBAL_FLAGS, k);

/** The global flags that say which instance to call, and as whom: instanceFrom reads them. */
export const CONNECTION_FLAGS: readonly string[] = ["url", "dba", "as"] satisfies GlobalFlag[];
/** How a command's usage lists them. */
export const CONNECTION_USAGE = {
  flags: "[--url <address>] [--dba <profile>] [--as <name>]",
  lines: [
    `  --url  The instance's address (default $${ENV.url})`,
    `  --dba  Sign each call with this profile of the dba CLI (default $${ENV.dba}, then the token in $${ENV.token})`,
    `  --as   Call as this name, in local mode (default $${ENV.as})`,
  ],
} as const;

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

/** JSON for fields holding objects or lists of them, and null where that is a value; text for the rest, which validation reads as the schema says. */
function flagValue(schema: JsonSchema, field: string, text: string | true): unknown {
  if (text === true) {
    if (schema.type === "boolean") return true;
    throw new Error(`--${flagName(field)} needs a value`);
  }
  const given = unlessNull(schema);
  if (given !== null) return text === "null" ? null : flagValue(given, field, text);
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

/** Who is calling, in headers made for each request: a device's signature is good for one. */
type Signer = (method: string, url: string) => Promise<Record<string, string>>;

/**
 * What the dba CLI, a Node program too, needs to go through the proxy that HTTPS_PROXY names, as
 * --use-env-proxy does for this one (bin.ts); and quietly, since Node 22 warns that it is new each time.
 */
const PROXIED = { NODE_USE_ENV_PROXY: "1", NODE_NO_WARNINGS: "1" } as const;

/** Ask the dba CLI to sign a request: it holds the device's key, and renews its credential. */
const signedBy = (profile: string, io: Io): Signer => async (method, url) => {
  if (!io.run) throw new Error("cannot run the dba CLI here");
  const { code, stdout } = await io.run(["dba", "--profile", profile, "headers", method, url], { ...PROXIED, ...definedIn(io.env ?? {}) }, "", new AbortController().signal, { quiet: true }).catch((e: unknown) => {
    throw new Error(`could not run the dba CLI (npm install -g @devicebasedauth/cli): ${e instanceof Error ? e.message : String(e)}`);
  });
  if (code !== 0) throw new Error(`the dba CLI did not sign the call (exit ${String(code)}): is the profile ${profile} enrolled for ${new URL(url).host}?`);
  return signedHeaders(stdout);
};

/** The environment's variables that are set. */
export const definedIn = (env: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).flatMap(([k, v]) => (v === undefined ? [] : [[k, v]])));

/**
 * The instance the flags or environment name, and who is calling: a flag before the environment,
 * then a dba profile, a token, or local mode's name.
 */
export function instanceFrom(flags: Map<string, string | true>, io: Io): { url: string; headers: Signer } {
  const env = io.env ?? {};
  const flag = (name: GlobalFlag) => textFlag(flags, name);
  const url = flag("url") ?? env[ENV.url];
  if (url === undefined || url === "") throw new Error(`Set ${ENV.url}, or pass --url, to say which instance to call`);
  const [dbaFlag, asFlag] = [flag("dba"), flag("as")];
  const dba = dbaFlag ?? (asFlag === undefined ? env[ENV.dba] : undefined);
  if (dba) return { url, headers: signedBy(dba, io) };
  const token = asFlag === undefined ? env[ENV.token] : undefined;
  const as = asFlag ?? env[ENV.as];
  const authorization = token ? `Bearer ${token}` : as ? `${LOCALDEV_SCHEME} ${as}` : null;
  const headers: Record<string, string> = authorization === null ? {} : { authorization };
  return { url, headers: async () => headers };
}

/** How long a call waits for someone's approval: as long as DBA gives its owner to answer. */
const APPROVAL_WAIT_S = 600;

/** A client for the instance the flags or environment name, which waits for approvals. */
export function connect(flags: Map<string, string | true>, io: Io): TodospaceClient {
  const { url, headers } = instanceFrom(flags, io);
  const asked = ({ approve_url }: Approval) => io.err(`waiting for an approval${approve_url === null ? ": devicebasedauth.org has asked whoever gives it" : `: ${approve_url}`}`);
  return createClient({ baseUrl: url, headers, approvals: { wait_s: APPROVAL_WAIT_S, asked }, ...(io.fetch ? { fetch: io.fetch } : {}) });
}

/** Refuse input its operation's schema does not allow, naming each field as its flag. */
export function requireValid(op: Operation, problems: readonly SchemaProblem[]): void {
  if (problems.length > 0) throw new Error(`${op.name}: ${problems.map((p) => `${flagName(p.path)} ${p.message}`).join("; ")}`);
}

/** The input an operation command's flags give, checked against its schema. */
function inputFrom(op: Operation, flags: Map<string, string | true>, io: Io, defaults: Record<string, unknown> = {}): Record<string, unknown> {
  const given = textFlag(flags, "input" satisfies GlobalFlag);
  const base = given === undefined ? {} : readJson("--input", given);
  if (!isRecord(base)) throw new Error("--input must be a JSON object");
  const raw: Record<string, unknown> = { ...defaults, ...base };
  const organization = io.env?.[ENV.organization];
  if (fieldOf(op.input, ORGANIZATION_FIELD) && organization) raw[ORGANIZATION_FIELD] ??= organization;
  for (const [field, text] of flags) {
    if (isGlobalFlag(field)) continue;
    const schema = fieldOf(op.input, field);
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
  let options: CallOptions;
  let oneLine: boolean;
  try {
    const key = textFlag(flags, IDEMPOTENCY_ARGUMENT);
    options = { dryRun: bareFlag(flags, "dry_run" satisfies GlobalFlag), ...defined({ idempotencyKey: key }) };
    oneLine = bareFlag(flags, "json" satisfies GlobalFlag);
    input = inputFrom(op, flags, io, defaults);
    client = connect(flags, io);
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 2;
  }
  try {
    const reply = await client.send(op, input, options);
    io.out(oneLine ? JSON.stringify(reply) : JSON.stringify(reply, null, 2));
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
  const fields = Object.entries(op.input.properties ?? {}).map(([field, declared]) => {
    const given = unlessNull(declared);
    const schema = given === null ? declared : { ...given, description: declared.description };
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
