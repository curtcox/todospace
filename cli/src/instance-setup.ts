// `todospace instance setup` (PLAN §6.4): register a deployed instance with the services it stands on, doing only
// what is missing, so that it can be run again whenever it stops. The dba CLI holds the credential, and Wrangler the
// Worker's secrets: a secret goes from one to the other on standard input, and is never printed (docs/deploying.md).
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SERVICE_NAME, TALLY_ORIGIN, WAIT_FIELD, audienceOf, explain, isRecord, namespaceOf, publicUrlOf, type HttpMethod } from "@todospace/spec";
import { runDba, runProxied, type DbaProfile } from "./call.ts";
import { BadFlags, bareFlag, dollarsFlag, flagName, parseFlags, textFlag } from "./flags.ts";
import { FILE_USAGE, WORKER, readInstance, renderToDir } from "./instance.ts";
import type { Io, RunOptions } from "./io.ts";
import { ENROLLMENT_TOKEN, called, credentialIn, enrolled, granting, profileAt, profileName, reach, waitFlag, waiting } from "./sign-in.ts";

export const INSTANCE_SETUP = "setup";
/** The Worker's secrets that this sets (worker/src/env.ts). */
const SECRETS = { decisions: "DBA_API_KEY", ledger: "TALLY_KEY", sealing: "SEALING_KEY" } as const;
type Secret = (typeof SECRETS)[keyof typeof SECRETS];
/** The variable with the key that tally's operator has besides a credential. */
const OPERATOR_KEY = "TALLY_OPERATOR_KEY";
const FLAGS = { env: "env", dba: "dba", fund: "fund", operator: "tally_operator", again: "again", wait: WAIT_FIELD } as const;
const TAKEN: ReadonlySet<string> = new Set(Object.values(FLAGS));
/** How long the credential made for this lasts, and how long to wait for an approval unless told. */
const WEEK_S = "604800";
const WAIT_S = "900";
const MICRODOLLARS = 1_000_000;

export const INSTANCE_USAGE = [
  "usage: todospace instance setup <file> --env <name> [--fund <dollars>] [--tally-operator <profile>] [--dba <profile>] [--wait-s <seconds>] [--again]",
  "  Registers a deployed instance: at devicebasedauth.org, with the API key it asks for decisions with, and at",
  "  tally, with an allowance to charge. Does only what is missing, so run it again whenever it stops.",
  "  Prints links for the instance's owner to approve, and never a secret.",
  "  --fund            Dollars, from 1 to 999, to move from the owner's balance at tally, if the instance has no allowance",
  `  --tally-operator  The dba profile of tally's operator, to register the service with; its key is taken from $${OPERATOR_KEY}`,
  "  --dba             The dba profile to keep the owner's credential for this in (default setup-<host>)",
  `  --wait-s          How long to wait for each approval (default ${WAIT_S})`,
  "  --again           Ask for that credential with a new link: the last was denied, ran out or was revoked",
  ...FILE_USAGE,
];

/** What a command said, as a JSON object; empty when it said anything else. */
function saidJson(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}
/** The objects in a list that something outside sent. */
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);

/** Wrangler's commands for secrets, in the Worker's package. */
const WRANGLER_SECRET = "exec wrangler secret".split(" ");
/** The Worker's secrets, through Wrangler, by the rendered config. */
function workerSecrets(config: string, io: Io) {
  const wrangler = (command: "put" | "list", ...args: string[]) => ["pnpm", "--dir", WORKER, ...WRANGLER_SECRET, command, ...args, "--config", config];
  const put = (name: Secret) => wrangler("put", name);
  return {
    put,
    async names(): Promise<ReadonlySet<unknown>> {
      const { code, stdout } = await runProxied(wrangler("list", "--format", "json"), io, { quiet: true });
      let list: unknown;
      try {
        list = JSON.parse(stdout);
      } catch {
        list = null;
      }
      // Taken for none, every key would be made again.
      if (code !== 0 || !Array.isArray(list)) throw new Error("Wrangler did not list the Worker's secrets: is it signed in to the instance's account, and the Worker deployed there?");
      return new Set(records(list).map((secret) => secret.name));
    },
    async set(name: Secret, value: string): Promise<void> {
      const { code } = await runProxied(put(name), io, {}, value);
      if (code !== 0) throw new Error(`Wrangler did not set ${name} (exit ${String(code)})`);
    },
  };
}

/** Calls to tally, signed by a dba profile. */
const tallyAt = (origin: string, profile: DbaProfile, io: Io) => async (path: string, args: readonly string[] = [], opts: RunOptions = {}): Promise<Record<string, unknown>> => {
  const { code, stdout } = await runDba(profile, "curl", [...args, "-sS", `${origin}${path}`], io, { quiet: true, ...opts });
  const said = saidJson(stdout);
  // Its errors have a code; nothing else of the answer is shown, since it may hold a key.
  if (code !== 0 || said.error !== undefined || Object.keys(said).length === 0) throw new Error(`tally did not do ${path}: ${typeof said.code === "string" ? said.code : `exit ${String(code)}`}${typeof said.error === "string" ? ` (${said.error})` : ""}`);
  return said;
};
type Tally = ReturnType<typeof tallyAt>;
const POST = "POST" satisfies HttpMethod;
const posting = (body: object): string[] => ["-X", POST, "-H", "Content-Type: application/json", "-d", JSON.stringify(body)];

/** Whom credentials for another tally are for. One that is known to its issuer as the public tally is keeps that name, wherever it is. */
async function audienceAt(origin: string, io: Io): Promise<string> {
  const said = await (io.fetch ?? fetch)(`${origin}/v1/config`).then((res) => res.text()).catch((e: unknown) => {
    throw new Error(`no answer from ${origin}, which the instance file names as TALLY_ORIGIN (${explain(e)})`);
  });
  const { audience } = saidJson(said);
  if (typeof audience !== "string" || audience === "") throw new Error(`${origin} does not say whom its credentials are for: is it a tally? The instance file names it as TALLY_ORIGIN`);
  return audience;
}

/** Register the service with tally as its operator, and give the key it shows once. */
async function registeredKey(tally: Tally, name: string, audience: string, wait: string, io: Io): Promise<string> {
  const operatorKey = io.env?.[OPERATOR_KEY];
  if (!operatorKey) throw new Error(`Set ${OPERATOR_KEY} to tally's operator key`);
  // In a file, since a command's arguments can be read by every program here.
  const dir = mkdtempSync(join(tmpdir(), "todospace-setup-"));
  try {
    const header = join(dir, "operator");
    writeFileSync(header, `X-Operator-Key: ${operatorKey}\n`, { mode: 0o600 });
    const asOperator = [`--dba-wait=${wait}`, "-H", `@${header}`];
    const { services } = await tally("/v1/admin/services", asOperator);
    if (!Array.isArray(services)) throw new Error("tally did not list its services");
    // Registering it again would change it, and a new key would stop whichever Worker has the old one.
    if (records(services).some((service) => service.id === name)) throw new Error(`${name} is registered at tally already, and only whoever registered it has its key. Set that as ${SECRETS.ledger}; or, if no Worker uses it, have the operator make another with rotate_key`);
    const { service_key } = await tally("/v1/admin/services", [...asOperator, ...posting({ id: name, name: audience, settings: {} })]);
    if (typeof service_key !== "string" || service_key === "") throw new Error("tally gave no key for the service");
    return service_key;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Have the owner's credential for this in the profile: one that works is left as it is. */
async function haveCredential(profile: DbaProfile, about: { owner: string; audience: string; hosts: readonly string[]; again: boolean; wait: string }, io: Io): Promise<void> {
  const { owner, audience, hosts, again, wait } = about;
  const held = await credentialIn(profile.profile, io);
  if (held && (held.account !== owner || !hosts.every((host) => held.audiences.includes(host)))) throw new Error(`profile ${profile.profile} holds another credential: name another with --dba`);
  if (held && !held.expired) {
    if ((await runDba(profile, "whoami", ["--online"], io, { quiet: true })).code === 0) return;
    if (!again) throw new Error(`the credential in profile ${profile.profile} was not accepted. To replace it, run this again with --again`);
  }
  const monthly = { spend_usd_per_month: 0.05 };
  const grants = [
    { actions: ["dba:audiences:read", "dba:audiences:write"], resources: [audience], limits: monthly },
    { actions: ["dba:keys:read", "dba:keys:write"], limits: monthly },
    { actions: ["tally:statement:read", "tally:allowance:write"] },
  ];
  const ask = ["--account", owner, ...called(`${SERVICE_NAME} setup of ${audience}`), "--aud", hosts.join(","), ...granting(WEEK_S, grants)];
  if (!(await enrolled(profile, { afresh: held !== null || again, wait, ask }, io))) throw new Error("not approved. Run this again to go on waiting for the same link, or with --again for a new one if it was denied or ran out");
}

/** The flags, checked before anything is asked or changed. */
function asked(argv: readonly string[]) {
  const { flags, positional, command } = parseFlags(argv);
  const stray = [...flags.keys()].find((f) => !TAKEN.has(f));
  if (stray !== undefined) throw new BadFlags(`instance ${INSTANCE_SETUP} has no --${flagName(stray)}: see todospace help instance`);
  const [file, ...more] = positional;
  const env = textFlag(flags, FLAGS.env);
  if (file === undefined || env === undefined || more.length > 0 || command.length > 0) throw new BadFlags(INSTANCE_USAGE[0]);
  const fund = dollarsFlag(flags, FLAGS.fund);
  return { file, env, fund, operator: textFlag(flags, FLAGS.operator), dba: textFlag(flags, FLAGS.dba), wait: waitFlag(flags) ?? WAIT_S, again: bareFlag(flags, FLAGS.again) };
}

export async function instanceSetupCommand(argv: readonly string[], given: Io): Promise<number> {
  const { file, env, fund, operator, dba, wait, again } = asked(argv);
  // The dba CLI would use these in place of the owner's own credential, which is the one asked for here.
  const io: Io = { ...given, env: { ...given.env, [ENROLLMENT_TOKEN]: undefined, [SECRETS.decisions]: undefined } };
  const config = renderToDir(file, env);
  const instance = readInstance(file).environments[env];
  if (!instance?.owner) throw new Error(`${file} names no owner for ${env}: set it to your devicebasedauth.org account, which approves this`);
  const url = publicUrlOf(instance);
  const audience = audienceOf(url);
  const found = await reach(url, io);
  if (found.audience !== audience) throw new Error(`${url} takes credentials for ${found.audience}, not ${audience}: deploy it from this instance file first`);
  const namespace = namespaceOf(instance);
  if (found.namespace !== namespace) throw new Error(`${url} goes by the namespace ${found.namespace}, not ${namespace}: deploy it from this instance file first`);

  const secrets = workerSecrets(config, io);
  const set = await secrets.names();
  const done = (what: string) => {
    io.out(`ok: ${what}`);
  };
  if (!set.has(SECRETS.sealing)) await secrets.set(SECRETS.sealing, randomBytes(48).toString("base64"));
  done(`the Worker has a key to seal what it keeps (${SECRETS.sealing})`);

  const profile = profileAt(profileName(dba ?? `setup-${audience}`), found.issuer);
  const tallyOrigin = instance.vars?.TALLY_ORIGIN ?? TALLY_ORIGIN;
  const tallyAudience = instance.vars?.TALLY_ORIGIN === undefined ? audienceOf(TALLY_ORIGIN) : await audienceAt(tallyOrigin, io);
  await haveCredential(profile, { owner: instance.owner, audience, hosts: [audienceOf(found.issuer), tallyAudience], again, wait }, io);
  done(`this machine may set ${audience} up, as profile ${profile.profile}`);

  if ((await runDba(profile, "audiences", ["setup", audience], io)).code !== 0) throw new Error(`${audience} is not registered at ${found.issuer} as it should be: do what dba says above, with dba --profile ${profile.profile}, then run this again`);
  done(`${audience} is registered at ${found.issuer}`);

  if (!set.has(SECRETS.decisions)) {
    const { code } = await runDba(profile, "keys", ["create", ...called(`${audience} decisions`), "--scopes", "authorize", "--aud", audience, ...waiting(wait), "--", ...secrets.put(SECRETS.decisions)], io);
    if (code !== 0) throw new Error(`the Worker has no ${SECRETS.decisions} yet: if dba is still waiting for an approval, collect the key as it says above, with dba --profile ${profile.profile}. Otherwise run this again`);
  }
  done(`the Worker may ask ${found.issuer} to decide (${SECRETS.decisions})`);

  if (!set.has(SECRETS.ledger)) {
    // tally shows a key once: it is kept until the Worker has it.
    const kept = join(dirname(config), "tally-key");
    if (!existsSync(kept)) {
      if (operator === undefined) {
        io.err(`Left: the Worker has no ${SECRETS.ledger}, so whatever costs is refused. ${tallyOrigin}'s operator runs this with --tally-operator, or registers the service ${namespace} (POST /v1/admin/services) and gives you its key, for: ${secrets.put(SECRETS.ledger).join(" ")}. Then run this again`);
        return 1;
      }
      writeFileSync(kept, await registeredKey(tallyAt(tallyOrigin, profileAt(operator, found.issuer), io), namespace, audience, wait, io), { mode: 0o600 });
    }
    await secrets.set(SECRETS.ledger, readFileSync(kept, "utf8"));
    rmSync(kept);
  }
  done(`${namespace} is a service at ${tallyOrigin} (${SECRETS.ledger})`);

  const tally = tallyAt(tallyOrigin, profile, io);
  const { holds } = await tally("/v1/statement?limit=1");
  if (!Array.isArray(holds)) throw new Error("tally's statement lists no allowances: is this CLI up to date?");
  const held = records(holds).filter((hold) => hold.service === namespace).reduce((sum, hold) => sum + Number(hold.held_microdollars ?? 0), 0);
  if (held === 0 && fund === undefined) {
    io.err(`Left: ${namespace} has no allowance from ${instance.owner} to charge. Run this again with --fund 5, or give it one at ${tallyOrigin}`);
    return 1;
  }
  if (held === 0) await tally(`/v1/allowances/${namespace}`, ["-H", `Idempotency-Key: ${randomUUID()}`, ...posting({ amount_microdollars: Number(fund) * MICRODOLLARS })]);
  done(held === 0 ? `${namespace} now has an allowance of $${String(fund)}` : `${namespace} has an allowance, with $${(held / MICRODOLLARS).toFixed(2)} left`);
  return 0;
}
