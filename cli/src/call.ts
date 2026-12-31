// Every operation in the list is a command (PLAN §8.4): its input fields are flags, checked
// against its schema here before anything is sent, and its reply is printed as JSON.
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { BASE64, IDEMPOTENCY_ARGUMENT, JSON_MEDIA_TYPE, LEASE_FIELD, LOCALDEV_SCHEME, OPERATIONS, ORGANIZATION_FIELD, TEXT_MEDIA_TYPE, TodospaceError, createClient, explain, fieldOf, isRecord, keysOf, signedHeaders, unlessNull, validate, defined, type Approval, type CallOptions, type IdKind, type JsonSchema, type Operation, type OperationName, type ReportOutcome, type SchemaProblem, type TodospaceClient } from "@todospace/spec";
import { BadFlags, bareFlag, flagName, parseFlags, textFlag } from "./flags.ts";
import { runnerOf, type Io, type RunOptions, type Runner } from "./io.ts";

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

/**
 * Fields whose own fields are flags too, since a call by hand nearly always gives one of them:
 * `ask --capabilities ts` for its status, `report --title "…"` for the one task in its list.
 */
const OPENED: Partial<Record<OperationName, string>> = { ask_for_work: "status", report_needed: "tasks" };

/** The field an operation's flags reach into, the schema of what is in it, and what its problems' paths begin with. */
function openedBy(op: Operation): { field: string; schema: JsonSchema; listed: boolean; prefix: string } | null {
  const field = Object.entries(OPENED).find(([name]) => name === op.name)?.[1];
  const schema = field === undefined ? undefined : fieldOf(op.input, field);
  if (field === undefined || schema === undefined) return null;
  return schema.items ? { field, schema: schema.items, listed: true, prefix: `${field}[0].` } : { field, schema, listed: false, prefix: `${field}.` };
}

/** Names a leased task for the calls made on its lease, in place of --lease and --fence. */
const LEASED_TASK = "task" satisfies IdKind;
/** Whether an operation is a call on a lease: it takes the lease, and the fence that came with it. */
const onLease = (op: Operation): boolean => fieldOf(op.input, LEASE_FIELD) !== undefined && fieldOf(op.input, "fence") !== undefined;

/** The operation a command names: an alias, or the operation's name with dashes or underscores. */
export function commandOperation(command: string): { op: Operation; defaults: Record<string, unknown> } | null {
  const alias = ALIASES[command];
  const name = alias?.op ?? command.replaceAll("-", "_");
  const op = OPERATIONS.find((o) => o.name === name);
  return op ? { op, defaults: alias?.defaults ?? {} } : null;
}

/** The media types of the files most often published, by the ending of their names. */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".csv": "text/csv",
  ".gif": "image/gif",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": JSON_MEDIA_TYPE,
  ".log": TEXT_MEDIA_TYPE,
  ".md": "text/markdown",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": TEXT_MEDIA_TYPE,
  ".webp": "image/webp",
  ".zip": "application/zip",
};

/** Whether a field takes a file's bytes: its flag takes the file's path. */
const takesFile = (schema: JsonSchema): boolean => schema.contentEncoding === BASE64;

/** A file, as its field takes it. */
function fileValue(schema: JsonSchema, field: string, path: string): string {
  const bytes = readFileSync(path);
  const sent = bytes.toString(BASE64);
  if (sent.length > (schema.maxLength ?? Infinity)) throw new Error(`--${flagName(field)}: ${path} is too large, with ${String(bytes.length)} bytes. It takes ${schema.description ?? "less"}`);
  return sent;
}

/** JSON for fields holding objects or lists of them, and null where that is a value; text for the rest, which validation reads as the schema says. */
function flagValue(schema: JsonSchema, field: string, text: string | true): unknown {
  if (text === true) {
    if (schema.type === "boolean") return true;
    throw new Error(`--${flagName(field)} needs a value`);
  }
  const given = unlessNull(schema);
  if (given !== null) return text === "null" ? null : flagValue(given, field, text);
  if (takesFile(schema)) return fileValue(schema, field, text);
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

/** Run a Node program, with nothing on its stdin, so that it goes through the proxy too. */
export const runProxied = async (command: readonly string[], io: Io, opts?: RunOptions, stdin = ""): ReturnType<Runner> =>
  runnerOf(io)(command, { ...PROXIED, ...definedIn(io.env ?? {}) }, stdin, new AbortController().signal, opts);

/** The dba CLI, as npm has it. */
export const DBA_PACKAGE = "@devicebasedauth/cli";
/** Its commands that this one runs. */
type DbaCommand = "audiences" | "curl" | "enroll" | "headers" | "keys" | "revoke" | "whoami";
/** One of its profiles, each a key and its credential, and who issues that when it is not its usual one. */
export interface DbaProfile {
  profile: string;
  origin?: string;
}
export const runDba = ({ profile, origin }: DbaProfile, command: DbaCommand, args: readonly string[], io: Io, opts?: RunOptions): ReturnType<Runner> =>
  runProxied(["dba", "--profile", profile, ...(origin === undefined ? [] : ["--origin", origin]), command, ...args], io, opts);

/** Ask the dba CLI to sign a request: it holds the device's key, and renews its credential. */
export const signedBy = (profile: string, io: Io): Signer => async (method, url) => {
  const { code, stdout } = await runDba({ profile }, "headers", [method, url], io, { quiet: true }).catch((e: unknown) => {
    throw new Error(`could not run the dba CLI (todospace sign-in installs it): ${e instanceof Error ? e.message : String(e)}`);
  });
  if (code !== 0) throw new Error(`the dba CLI did not sign the call (exit ${String(code)}): is the profile ${profile} enrolled for ${new URL(url).host}? todospace sign-in enrolls it`);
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

/** Put what the flags said of an operation's opened field into it, beside what its JSON says. */
function open(op: Operation, { field, listed }: NonNullable<ReturnType<typeof openedBy>>, raw: Record<string, unknown>, inside: Record<string, unknown>): void {
  const names = Object.keys(inside);
  if (listed) {
    if (raw[field] === undefined) raw[field] = [inside];
    else if (names.length > 0) throw new Error(`--${flagName(names[0] ?? "")} describes the one task to report: put it in --${flagName(field)} instead, or leave that out`);
  } else if (names.length > 0) {
    const given = raw[field] ?? {};
    if (!isRecord(given)) throw new Error(`${op.name}: ${flagName(field)} must be an object`);
    raw[field] = { ...given, ...inside };
  }
}

/** The flags with --lease and --fence in place of --task: those of the lease its caller holds on it. */
async function withLease(op: Operation, flags: Map<string, string | true>, io: Io): Promise<Map<string, string | true>> {
  const task = onLease(op) ? textFlag(flags, LEASED_TASK) : undefined;
  if (task === undefined) return flags;
  if (flags.has(LEASE_FIELD) || flags.has("fence")) throw new BadFlags(`--${LEASED_TASK} stands for --lease and --fence: give one or the other`);
  const organization = textFlag(flags, ORGANIZATION_FIELD) ?? io.env?.[ENV.organization];
  if (!organization) throw new BadFlags(`Name the organization with --${ORGANIZATION_FIELD} or $${ENV.organization}`);
  const { leases } = await connect(flags, io).call("list_my_leases", { organization });
  const held = leases.find((l) => l.task.id === task);
  if (!held) throw new Error(`you hold no lease on ${task}: ${leases.length === 0 ? "you hold none" : `you hold ${leases.map((l) => l.task.id).join(", ")}`}`);
  const { [LEASED_TASK]: _task, ...others } = Object.fromEntries(flags);
  return new Map(Object.entries({ ...others, [LEASE_FIELD]: held.lease.id, fence: String(held.lease.fence) }));
}

/** The input an operation command's flags give, checked against its schema. */
function inputFrom(op: Operation, flags: Map<string, string | true>, io: Io, defaults: Record<string, unknown> = {}): Record<string, unknown> {
  const given = textFlag(flags, "input" satisfies GlobalFlag);
  const base = given === undefined ? {} : readJson("--input", given);
  if (!isRecord(base)) throw new Error("--input must be a JSON object");
  const raw: Record<string, unknown> = { ...defaults, ...base };
  const organization = io.env?.[ENV.organization];
  if (fieldOf(op.input, ORGANIZATION_FIELD) && organization) raw[ORGANIZATION_FIELD] ??= organization;
  const opened = openedBy(op);
  const inside: Record<string, unknown> = {};
  for (const [field, text] of flags) {
    if (isGlobalFlag(field)) continue;
    const own = fieldOf(op.input, field);
    const schema = own ?? (opened ? fieldOf(opened.schema, field) : undefined);
    if (!schema) throw new Error(`${op.name} has no --${flagName(field)}: see todospace help ${op.name}`);
    (own ? raw : inside)[field] = flagValue(schema, field, text);
    const said = takesFile(schema) && typeof text === "string" ? MEDIA_TYPES[extname(text).toLowerCase()] : undefined;
    if (said !== undefined && op.name === ("publish_content" satisfies OperationName)) raw.type ??= said;
  }
  if (opened) open(op, opened, raw, inside);
  const { value, problems } = validate(op.input, raw, { coerce: true });
  requireValid(op, problems.map((p) => (opened && p.path.startsWith(opened.prefix) ? { ...p, path: p.path.slice(opened.prefix.length) } : p)));
  if (!isRecord(value)) throw new Error(`${op.name}'s input is not an object`);
  return value;
}

/** Run an operation command. Exit 0 on a reply, 1 when the server refuses, 2 for bad flags. */
export async function callCommand(op: Operation, argv: readonly string[], io: Io, defaults: Record<string, unknown> = {}): Promise<number> {
  const { flags: given, positional, command } = parseFlags(argv);
  const stray = positional[0] ?? command[0];
  if (stray !== undefined) {
    io.err(`${op.name} takes only flags, not ${stray}: see todospace help ${op.name}`);
    return 2;
  }
  let input: Record<string, unknown>;
  let client: TodospaceClient;
  let options: CallOptions;
  let oneLine: boolean;
  let flags: Map<string, string | true>;
  try {
    flags = await withLease(op, given, io);
  } catch (e) {
    io.err(refusal(e));
    return e instanceof BadFlags ? 2 : 1;
  }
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
    const hint = reportHint(e, io);
    if (hint !== null) io.err(hint);
    return 1;
  }
}

/** The command that tells whoever runs the instance of a fault of theirs. */
export const REPORT_PROBLEM = "report-problem";
/** How to tell them of this one, for a person at a terminal; null for a refusal that is no fault. It is not asked here: a loop of calls would stop at the question. */
function reportHint(e: unknown, io: Io): string | null {
  if (io.ask === undefined || !(e instanceof TodospaceError) || e.status < 500) return null;
  return `To tell the people who run it: todospace ${REPORT_PROBLEM} --code ${e.code}${e.requestId === null ? "" : ` --request ${e.requestId}`}`;
}

/** What went wrong, in a line, after the server's code if it refused. */
export const refusal = (e: unknown): string => (e instanceof TodospaceError ? `${e.code}: ${explain(e)}` : explain(e));

/** Help for the fields of an object that flags give. */
function fieldsHelp(object: JsonSchema): string[] {
  const required = new Set(object.required ?? []);
  return Object.entries(object.properties ?? {}).map(([field, declared]) => {
    const given = unlessNull(declared);
    const schema = given === null ? declared : { ...given, description: declared.description };
    const kind = takesFile(schema) ? "path" : schema.enum ? schema.enum.join("|") : schema.type === "array" && schema.items?.type !== "object" ? "a,b" : schema.type === "object" || schema.type === "array" ? "json" : (schema.type ?? "value");
    const notes = [required.has(field) ? "required" : "", schema.description ?? "", field === ORGANIZATION_FIELD ? `default $${ENV.organization}` : ""].filter(Boolean).join(". ");
    return `  --${flagName(field)} <${kind}>${notes ? `  ${notes}` : ""}`;
  });
}

/** Help for one operation: what it does, and its flags. */
export function operationHelp(op: Operation): string[] {
  const alias = keysOf(ALIASES).find((a) => ALIASES[a]?.op === op.name);
  const opened = openedBy(op);
  const fields = fieldsHelp(op.input);
  const inside = opened ? [`  ${opened.listed ? `Or, in place of --${flagName(opened.field)}, for one of them` : `Or, for the fields of --${flagName(opened.field)}`}:`, ...fieldsHelp(opened.schema)] : [];
  return [
    `todospace ${flagName(op.name)}${alias ? ` (or ${alias})` : ""}: ${op.summary}`,
    `  ${op.method} ${op.path}${op.scope ? `, needs ${op.scope}` : ""}`,
    ...fields,
    ...(onLease(op) ? [`  --${LEASED_TASK} <string>  In place of --lease and --fence: the task you hold a lease on`] : []),
    ...inside,
    ...Object.entries(GLOBAL_FLAGS).map(([f, d]) => `  --${flagName(f)}  ${d}`),
  ];
}
