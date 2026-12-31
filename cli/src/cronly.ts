// `todospace cronly` (PLAN §5.0, §12): what an owner saves at cronly to have an organization's
// system_run called daily, by a job of their own that signs in with a credential for nothing else.
// todospace never calls cronly itself: the job is the owner's, to see, pause and pay for (docs/cronly.md).
import { IDEMPOTENCY_HEADER, OPERATION_BY_NAME, ORGANIZATION_FIELD, audienceOf, createClient, defined, isHttps, organizationResource, qualify, requestFor, type HttpMethod, type OperationName } from "@todospace/spec";
import { ENV, type GlobalFlag } from "./call.ts";
import { BadFlags, flagName, parseFlags, textFlag } from "./flags.ts";
import type { Io } from "./io.ts";

/** The command. */
export const CRONLY = "cronly";
const DEFAULTS = { cron: "0 6 * * *", timezone: "UTC", monthly_usd: "1" } as const;

export const CRONLY_USAGE = [
  "usage: todospace cronly [--url <address>] [--organization <id>] [--cron <schedule>] [--timezone <name>] [--monthly-usd <amount>]",
  "  What to save at cronly for a job that has an organization checked, and its digest made, each day:",
  "  the requests to send there, in order, as JSON. Sends cronly nothing itself.",
  `  --url           The instance's address (default $${ENV.url})`,
  `  --organization  Which (default $${ENV.organization})`,
  `  --cron          When, as a five-field cron expression (default "${DEFAULTS.cron}")`,
  `  --timezone      Whose clock that is by (default ${DEFAULTS.timezone})`,
  `  --monthly-usd   The spending limit that the job's credential names (default ${DEFAULTS.monthly_usd})`,
];
const URL_FLAG: GlobalFlag = "url";
const FLAGS: readonly string[] = [URL_FLAG, ORGANIZATION_FIELD, ...Object.keys(DEFAULTS)];

/** The requests, by cronly's API: the call, when to make it, and leave for it to sign in here for that alone. */
function requests(url: string, namespace: string, organization: string, { cron, timezone, monthly_usd }: Record<keyof typeof DEFAULTS, string>): { method: HttpMethod; path: string; body: unknown }[] {
  const run = OPERATION_BY_NAME.get("system_run" satisfies OperationName);
  if (run?.scope == null) throw new Error("there is no system_run for a credential to allow");
  const call = requestFor(run, { [ORGANIZATION_FIELD]: organization }, url);
  const host = audienceOf(url);
  // cronly's names have only small letters, digits and hyphens.
  const name = `todospace-${organization.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.slice(0, 64);
  return [
    {
      method: "PUT",
      path: `/api/actions/${name}`,
      // A run tried again has the same id, so gets the first one's answer.
      body: { type: "http", method: call.method, url: call.url, headers: { Authorization: `{{dba.${host}}}`, [IDEMPOTENCY_HEADER]: "{{run.id}}" }, timeout_seconds: 30 },
    },
    { method: "PUT", path: `/api/jobs/${name}`, body: { action: name, cron, timezone, overlap: "skip", missed: "run_once", retries: 2 } },
    {
      method: "POST",
      path: `/api/jobs/${name}/dba`,
      body: { access: { aud: [host], grants: [{ actions: [qualify(run.scope, namespace)], resources: [organizationResource(organization)], limits: { spend_usd_per_month: Number(monthly_usd) } }] } },
    },
  ];
}

export async function cronlyCommand(argv: readonly string[], io: Io): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const stray = [...flags.keys()].find((f) => !FLAGS.includes(f));
  if (stray !== undefined) throw new BadFlags(`cronly has no --${flagName(stray)}: see todospace help cronly`);
  if (positional.length > 0 || command.length > 0) throw new BadFlags("cronly takes only flags: see todospace help cronly");
  const url = textFlag(flags, URL_FLAG) ?? io.env?.[ENV.url];
  const organization = textFlag(flags, ORGANIZATION_FIELD) ?? io.env?.[ENV.organization];
  if (!url) throw new BadFlags(`Set ${ENV.url}, or pass --url, to say which instance the job is to call`);
  if (!organization) throw new BadFlags(`Set ${ENV.organization}, or pass --organization, to say which organization it is for`);
  if (!URL.canParse(url) || !isHttps(url)) throw new BadFlags(`--url must be an https address, for cronly to call: ${url}`);
  const cron = textFlag(flags, "cron") ?? DEFAULTS.cron;
  if (cron.trim().split(/\s+/).length !== 5) throw new BadFlags(`--cron takes five fields, as "${DEFAULTS.cron}" has`);
  const monthly_usd = textFlag(flags, "monthly_usd") ?? DEFAULTS.monthly_usd;
  if (!/^\d+(\.\d{1,6})?$/.test(monthly_usd)) throw new BadFlags("--monthly-usd takes an amount in US dollars, such as 0.5");
  const { namespace } = await createClient({ baseUrl: url, ...defined({ fetch: io.fetch }) }).call("get_sign_in", {});
  io.out(JSON.stringify(requests(url, namespace, organization, { cron, timezone: textFlag(flags, "timezone") ?? DEFAULTS.timezone, monthly_usd }), null, 2));
  return 0;
}
