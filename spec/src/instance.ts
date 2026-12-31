// Instance files (PLAN §6.4). The repository describes todospace, never a deployment: each
// operator keeps an instance file, in a repository of their own, naming for each environment the
// Worker, its host, account, resources, providers and owner. `renderWrangler` turns one
// environment into a complete Wrangler config; `todospace instance render` writes it to disk.
// Modelled on cloudmail's spec/src/instance.ts (MIT, same author).
import { NAMESPACE } from "./actions.ts";
import { DEPLOYED_ENVIRONMENT } from "./environments.ts";
import { PROVIDER_CHOICES, PROVIDER_KINDS, PROVIDER_VARS, type ProviderKind } from "./providers.ts";
import { REPORT_SETTINGS, type ReportSettings } from "./reports.ts";
import { JSON_SCHEMA_DIALECT, oneOf, problemsText, s, validate, type SchemaProblem } from "./schema.ts";

/** What an address people are sent to starts with. */
export const HTTPS_ADDRESS = "^https://";

/** Names that hold secrets: set them with `wrangler secret put`, never in an instance file. */
export const SECRET_VAR = /(_TOKEN|_SECRET|_KEY|_PASSWORD)$/;

/** Variables the renderer sets from the instance file's own fields. */
export const RENDERED_VARS = ["ENVIRONMENT", "PUBLIC_URL", "OWNER_DBA_ACCOUNT", "NAMESPACE", "PROBLEM_REPORTS", ...PROVIDER_KINDS.map((k) => PROVIDER_VARS[k])] as const;
export type RenderedVar = (typeof RENDERED_VARS)[number];
const isRenderedVar = oneOf(RENDERED_VARS);

/** Deployed providers: the local stand-ins serve only local mode and tests. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Object.fromEntries cannot keep a mapped type; the filter builds exactly this one
export const DEPLOYED_PROVIDERS = Object.fromEntries(PROVIDER_KINDS.map((k) => [k, PROVIDER_CHOICES[k].filter((c) => c !== "local")])) as { [K in ProviderKind]: Exclude<(typeof PROVIDER_CHOICES)[K][number], "local">[] };

const name = (description: string) => s.str({ minLength: 1, maxLength: 63, pattern: "^[a-z0-9]([a-z0-9-]*[a-z0-9])?$", description });

export const INSTANCE_ENV_SCHEMA = s.obj({
  worker: name("The Worker's name"),
  host: s.str({ maxLength: 253, pattern: "^[a-z0-9.-]+\\.[a-z]{2,}$", description: "Host name for the site, API and MCP server, served as a custom domain" }),
  "public_url?": s.str({ maxLength: 300, pattern: HTTPS_ADDRESS, description: "Where people reach this instance, for links in alerts. Defaults to https://<host>" }),
  account_id: s.str({ pattern: "^[0-9a-f]{32}$", description: "Cloudflare account id" }),
  prefix: name("Prefix for the D1 database and other resources, so several instances share an account"),
  d1_id: s.str({ pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", description: "The D1 database id `wrangler d1 create` printed" }),
  providers: s.obj(Object.fromEntries(PROVIDER_KINDS.map((k) => [k, s.enum(DEPLOYED_PROVIDERS[k])])), { description: "The service behind each provider adapter (PLAN §6.3)" }),
  "owner?": s.str({ maxLength: 200, description: "The DBA account that may claim the instance (empty until you know it)" }),
  "namespace?": s.str({ pattern: "^[a-z][a-z0-9-]{1,31}$", description: `What the instance goes by at its issuer, before the colon of each action, and at its tally, as a service. Each gives a name to one site only. Defaults to ${NAMESPACE}` }),
  "problem_reports?": REPORT_SETTINGS,
  "vars?": s.record(s.str({ maxLength: 2000 }), { description: "Other non-secret variables, such as DBA_ISSUER" }),
});

export const INSTANCE_SCHEMA = s.obj({
  "$schema?": s.str(),
  "description?": s.str({ maxLength: 500 }),
  environments: s.record(INSTANCE_ENV_SCHEMA, { description: "Environments by name, such as production" }),
});

export interface InstanceEnv {
  worker: string;
  host: string;
  public_url?: string;
  account_id: string;
  prefix: string;
  d1_id: string;
  providers: { [K in ProviderKind]: (typeof DEPLOYED_PROVIDERS)[K][number] };
  owner?: string;
  namespace?: string;
  problem_reports?: ReportSettings;
  vars?: Record<string, string>;
}

export interface Instance { description?: string; environments: Record<string, InstanceEnv> }

/** Where people reach an environment. */
export const publicUrlOf = (e: InstanceEnv): string => e.public_url ?? `https://${e.host}`;

/** What an environment goes by at its issuer and its tally. */
export const namespaceOf = (e: InstanceEnv): string => e.namespace ?? NAMESPACE;

/** Every problem with an instance file, by path; empty when it can be rendered. */
export function validateInstance(value: unknown): SchemaProblem[] {
  const r = validate(INSTANCE_SCHEMA, value);
  if (r.problems.length) return r.problems;
  const problems: SchemaProblem[] = [];
  const envs = r.value.environments;
  if (!Object.keys(envs).length) problems.push({ path: "environments", message: "must name at least one environment" });
  const seen = new Map<string, string>();
  for (const [envName, e] of Object.entries(envs)) {
    const at = (f: string) => `environments.${envName}.${f}`;
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(envName)) problems.push({ path: `environments.${envName}`, message: "environment names are lowercase letters, digits and dashes" });
    for (const k of Object.keys(e.vars ?? {})) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(k)) problems.push({ path: at(`vars.${k}`), message: "variable names are upper case" });
      if (SECRET_VAR.test(k)) problems.push({ path: at(`vars.${k}`), message: "is a secret: set it with `wrangler secret put`, not in the instance file" });
      if (isRenderedVar(k)) problems.push({ path: at(`vars.${k}`), message: "is set from the instance file's own fields" });
    }
    // Two environments in one account must not share a Worker, resources or a host.
    const own: readonly { what: "worker" | "prefix" | "host"; key: string }[] = [
      { what: "worker", key: `${e.account_id}/worker/${e.worker}` },
      { what: "prefix", key: `${e.account_id}/prefix/${e.prefix}` },
      { what: "host", key: `host/${e.host}` },
    ];
    for (const { what, key } of own) {
      const other = seen.get(key);
      if (other) problems.push({ path: at(what), message: `is the same as ${other}'s` });
      else seen.set(key, envName);
    }
  }
  return problems;
}

/** What the renderer takes from the checked-in local config (worker/wrangler.jsonc). */
export interface WranglerBase {
  compatibility_date: string;
  compatibility_flags?: string[];
  durable_objects?: { bindings: { name: string; class_name: string }[] };
  migrations?: unknown[];
  assets?: { directory: string; binding: string; not_found_handling?: string; run_worker_first?: string[] };
  triggers?: { crons: string[] };
  observability?: unknown;
  ratelimits?: unknown[];
  version_metadata?: { binding: string };
  vars?: Record<string, string>;
}

/** Paths in the rendered config, relative to where it is written. */
export interface RenderPaths {
  main: string;
  migrations: string;
  assets: string;
}

/** The resource names an environment uses, all derived from its prefix. */
export function instanceResources(e: InstanceEnv) {
  return { d1: e.prefix };
}

/** Thrown for a value that is not a valid instance file, with every problem. */
export class InvalidInstance extends Error {
  readonly problems: SchemaProblem[];
  constructor(problems: SchemaProblem[]) {
    super(`invalid instance file: ${problemsText(problems)}`);
    this.problems = problems;
  }
}

/** Throws InvalidInstance unless the value is a valid instance file. */
export function assertInstance(value: unknown): asserts value is Instance {
  const problems = validateInstance(value);
  if (problems.length) throw new InvalidInstance(problems);
}

/** A complete Wrangler config for one environment of an instance. Throws on an invalid instance. */
export function renderWrangler(instance: Instance, envName: string, base: WranglerBase, paths: RenderPaths): Record<string, unknown> {
  assertInstance(instance);
  const e = instance.environments[envName];
  if (!e) throw new Error(`no environment ${envName}; the file has ${Object.keys(instance.environments).join(", ")}`);
  const r = instanceResources(e);
  const vars: Record<string, string> = {
    // Defaults from the local config, without its local-only values.
    ...Object.fromEntries(Object.entries(base.vars ?? {}).filter(([k]) => !isRenderedVar(k))),
    ...(e.vars ?? {}),
    ENVIRONMENT: DEPLOYED_ENVIRONMENT,
    PUBLIC_URL: publicUrlOf(e),
    OWNER_DBA_ACCOUNT: e.owner ?? "",
    NAMESPACE: namespaceOf(e),
    PROBLEM_REPORTS: e.problem_reports ? JSON.stringify(e.problem_reports) : "",
    ...Object.fromEntries(PROVIDER_KINDS.map((k) => [PROVIDER_VARS[k], e.providers[k]])),
  };
  return {
    name: e.worker,
    account_id: e.account_id,
    main: paths.main,
    compatibility_date: base.compatibility_date,
    ...(base.compatibility_flags ? { compatibility_flags: base.compatibility_flags } : {}),
    workers_dev: false,
    preview_urls: false,
    routes: [{ pattern: e.host, custom_domain: true }],
    vars,
    ...(base.assets ? { assets: { ...base.assets, directory: paths.assets } } : {}),
    ...(base.durable_objects ? { durable_objects: base.durable_objects } : {}),
    ...(base.migrations ? { migrations: base.migrations } : {}),
    d1_databases: [{ binding: "DB", database_name: r.d1, database_id: e.d1_id, migrations_dir: paths.migrations }],
    ...(base.triggers ? { triggers: base.triggers } : {}),
    ...(base.ratelimits ? { ratelimits: base.ratelimits } : {}),
    ...(base.version_metadata ? { version_metadata: base.version_metadata } : {}),
    ...(base.observability ? { observability: base.observability } : {}),
  };
}

/** The instance file schema as a standalone JSON Schema document (spec/instance.schema.json). */
export function instanceJsonSchema(): Record<string, unknown> {
  return { $schema: JSON_SCHEMA_DIALECT, $id: "urn:todospace:schemas:instance", title: "todospace instance file", ...INSTANCE_SCHEMA };
}
