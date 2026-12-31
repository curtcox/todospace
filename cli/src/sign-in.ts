// `todospace sign-in` (PLAN §8.4): enroll this machine at an instance as a worker, in one command. The
// instance says whom its credentials are for and who issues them; the dba CLI makes the key, keeps it,
// and prints the link that someone approves. What a cloud session needs besides is in docs/sign-in.md.
import { hostname } from "node:os";
import { DBA_ISSUER, OPERATIONS, ORGANIZATION_FIELD, ROLE_SCOPES, SERVICE_NAME, TodospaceError, WAIT_FIELD, audienceOf, createClient, defined, explain, isRecord, qualify, type SignInMethod } from "@todospace/spec";
import { DBA_PACKAGE, ENV, connect, runDba, runProxied, type DbaProfile, type GlobalFlag } from "./call.ts";
import { BadFlags, bareFlag, flagName, parseFlags, textFlag, wholeFlag } from "./flags.ts";
import type { Io, RunOptions } from "./io.ts";

/** The command. */
export const SIGN_IN = "sign-in";
const CONNECTION = { url: "url", dba: "dba" } as const satisfies Partial<Record<GlobalFlag, GlobalFlag>>;
const FLAGS: readonly string[] = [CONNECTION.url, CONNECTION.dba, "name", WAIT_FIELD, "again"];
/** What a worker's calls need, and no more: an owner's rights are asked for by hand. */
const SCOPES = ROLE_SCOPES.worker.filter((scope) => OPERATIONS.some((op) => op.scope === scope));
/** The variable from which the dba CLI takes a token that enrolls without an approval. */
export const ENROLLMENT_TOKEN = "DBA_ENROLLMENT_TOKEN";

export const SIGN_IN_USAGE = [
  "usage: todospace sign-in [--url <address>] [--dba <profile>] [--name <text>] [--wait-s <seconds>] [--again]",
  "  Signs this machine in to an instance as a worker: installs the dba CLI if it is missing, asks for a",
  "  credential, prints a link for you to approve, and waits. Run again, it goes on waiting for the same link.",
  "  A credential that works is left as it is.",
  `  --url     The instance's address (default $${ENV.url})`,
  `  --dba     The profile of the dba CLI to keep it in (default $${ENV.dba}, then ${SERVICE_NAME})`,
  "  --name    What to call this machine where you approve it (default its host name)",
  "  --wait-s  How long the link is good for, and to wait for it (default 900)",
  "  --again   Ask with a new link: the last was denied or ran out, or the credential was revoked",
  "In a cloud session:",
  `  Its environment must allow the instance's host, ${new URL(DBA_ISSUER).host}, and npm's registry to install dba.`,
  "  Each new session starts without the key, so it asks again. To be asked once for many, put an enrollment",
  `  token in $${ENROLLMENT_TOKEN}: docs/sign-in.md says how.`,
];

/** Stop unless the instance and the issuer both answer, naming every host that does not: allowing them one at a time takes a session each. */
export async function reach(url: string, io: Io): Promise<{ methods: readonly SignInMethod[]; issuer: string; audience: string; namespace: string }> {
  const lost: { host: string; why: string }[] = [];
  const miss = (address: string) => (e: unknown): null => {
    // An instance that answers with an error is there: what it says is the trouble.
    if (e instanceof TodospaceError) throw e;
    lost.push({ host: new URL(address).host, why: explain(e) });
    return null;
  };
  const found = await createClient({ baseUrl: url, ...defined({ fetch: io.fetch }) }).call("get_sign_in", {}).catch(miss(url));
  const issuer = found?.issuer ?? DBA_ISSUER;
  if (found === null || !found.methods.includes("localdev")) await (io.fetch ?? fetch)(issuer, { method: "HEAD" }).catch(miss(issuer));
  if (found !== null && lost.length === 0) return found;
  const hosts = lost.map((l) => l.host).join(" and ");
  throw new Error(`no answer from ${lost.map((l) => `${l.host} (${l.why})`).join(", nor from ")}. In a cloud session, allow ${hosts} in the network settings of its environment, then start a new session (docs/sign-in.md)`);
}

/** Whether running a command failed because there is no such command. */
const isMissing = (e: unknown): boolean => e instanceof Error && "code" in e && e.code === "ENOENT";

/** The credential a profile holds, as `dba whoami` tells it; null when it holds none. Installs the dba CLI when there is none. */
export async function credentialIn(profile: string, io: Io): Promise<{ account: unknown; audiences: unknown[]; expired: boolean } | null> {
  const look = () => runDba({ profile }, "whoami", ["--json"], io, { quiet: true, hushed: true });
  const { code, stdout } = await look().catch(async (e: unknown) => {
    if (!isMissing(e)) throw e;
    const install = ["npm", "install", "--global", DBA_PACKAGE];
    io.err(`There is no dba CLI here: ${install.join(" ")}`);
    const installed = await runProxied(install, io);
    if (installed.code !== 0) throw new Error(`could not install the dba CLI: ${install.join(" ")} ended with ${String(installed.code)}`);
    return look();
  });
  if (code !== 0) return null;
  const said: unknown = JSON.parse(stdout);
  const credential = isRecord(said) ? said.credential : null;
  if (!isRecord(credential)) throw new Error("could not read what dba whoami said: is the dba CLI up to date?");
  const { acct, aud, exp } = credential;
  return { account: acct, audiences: Array.isArray(aud) ? aud : [aud], expired: typeof exp === "number" && exp * 1000 <= Date.now() };
}

/** Flags of the dba CLI: how long to wait for an approval, and what is approved is called. */
export const waiting = (seconds: string): string[] => ["--wait", seconds];
export const called = (name: string): string[] => ["--name", name];
/** And what a credential is for, and for how many seconds. */
export const granting = (seconds: string, grants: readonly object[]): string[] => ["--lifetime", seconds, ...grants.flatMap((grant) => ["--grant", JSON.stringify(grant)])];

/**
 * Ask for a credential and wait until someone approves it; whether they did. A link from a run that was cut
 * short is still good: dba prints it again, or nothing when there is none. Afresh, it is given up for a new one,
 * and so is what the profile holds.
 */
export async function enrolled(profile: DbaProfile, { afresh, wait, ask }: { afresh: boolean; wait: string | undefined; ask: readonly string[] }, io: Io): Promise<boolean> {
  const enroll = (args: readonly string[], opts?: RunOptions) => runDba(profile, "enroll", [...args, ...(wait === undefined ? [] : waiting(wait))], io, opts);
  const resumed = afresh ? null : await enroll(["--resume"], { hushed: true });
  const { code } = resumed && (resumed.code === 0 || resumed.stdout !== "") ? resumed : await enroll([...(afresh ? ["--force"] : []), ...ask]);
  return code === 0;
}

/** A dba profile at an issuer, which is named only when it is not dba's usual one. */
export const profileAt = (profile: string, issuer: string): DbaProfile => ({ profile, ...(issuer === DBA_ISSUER ? {} : { origin: issuer }) });

/** A profile's name goes into a command to copy, and names a folder. */
export function profileName(name: string): string {
  if (!/^[\w.-]+$/.test(name)) throw new BadFlags(`--${CONNECTION.dba} takes a name of letters, digits, dots and dashes: ${name}`);
  return name;
}

/** How long to wait for an approval, as the flag has it. */
export const waitFlag = (flags: Map<string, string | true>): string | undefined => wholeFlag(flags, WAIT_FIELD, "seconds");

/** Say who this is now, that it may do a worker's calls, and how to go on. */
async function confirm(url: string, namespace: string, profile: string, io: Io): Promise<void> {
  const client = connect(new Map([[CONNECTION.url, url], [CONNECTION.dba, profile]]), io);
  const me = await client.call("whoami", {});
  const lacks = SCOPES.filter((scope) => !me.scopes.includes(scope));
  if (lacks.length > 0) throw new Error(`the credential in profile ${profile} is not for ${lacks.map((scope) => qualify(scope, namespace)).join(", ")}: name another profile with --${CONNECTION.dba} to make one that is`);
  const { organizations } = await client.call("list_my_organizations", {});
  io.out(`Signed in to ${url} as ${me.display_name}. For the commands that follow:`);
  io.out(`export ${ENV.url}=${url} ${ENV.dba}=${profile}${organizations.length === 1 ? ` ${ENV.organization}=${organizations[0]?.id ?? ""}` : ""}`);
  if (organizations.length === 0) io.out("You belong to no organization yet: ask an owner of one for an invitation (todospace help accept-invitation).");
  if (organizations.length > 1) io.out(`and --${ORGANIZATION_FIELD}, or $${ENV.organization}: ${organizations.map((o) => `${o.id} (${o.name})`).join(", ")}`);
}

export async function signInCommand(argv: readonly string[], io: Io): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const stray = [...flags.keys()].find((f) => !FLAGS.includes(f));
  if (stray !== undefined) throw new BadFlags(`${SIGN_IN} has no --${flagName(stray)}: see todospace help ${SIGN_IN}`);
  if (positional.length > 0 || command.length > 0) throw new BadFlags(`${SIGN_IN} takes only flags: see todospace help ${SIGN_IN}`);
  const given = textFlag(flags, CONNECTION.url) ?? io.env?.[ENV.url];
  if (!given) throw new BadFlags(`Set ${ENV.url}, or pass --url, to say which instance to sign in to`);
  if (!URL.canParse(given)) throw new BadFlags(`--url must be an address, such as https://tasks.example.com: ${given}`);
  const url = new URL(given).origin;
  const profile = profileName(textFlag(flags, CONNECTION.dba) ?? (io.env?.[ENV.dba] || SERVICE_NAME));
  const wait = waitFlag(flags);
  const again = bareFlag(flags, "again");

  const { methods, issuer, audience, namespace } = await reach(url, io);
  if (methods.includes("localdev")) throw new Error(`${url} is in local mode, where a name will do: --as <name>, or $${ENV.as}`);
  if (audience !== audienceOf(url)) throw new Error(`${url} takes credentials for ${audience}: sign in at that address`);

  const held = await credentialIn(profile, io);
  if (held && !held.audiences.includes(audience)) throw new Error(`profile ${profile} is signed in to ${held.audiences.join(", ")}: name another with --${CONNECTION.dba}`);
  if (held && !held.expired) {
    try {
      await confirm(url, namespace, profile, io);
      return 0;
    } catch (e) {
      if (!(e instanceof TodospaceError && e.status === 401)) throw e;
      if (!again) throw new Error(`${audience} refuses the credential in profile ${profile}: ${explain(e)}. To replace it, run this again with --again`);
    }
  }

  // Nothing is lost by asking afresh here: what the profile holds is no use, or was asked to be replaced.
  const afresh = held !== null || again || Boolean(io.env?.[ENROLLMENT_TOKEN]);
  const ask = ["--aud", audience, ...SCOPES.flatMap((scope) => ["--action", qualify(scope, namespace)]), ...called(textFlag(flags, "name") ?? `${SERVICE_NAME} worker on ${hostname()}`)];
  if (!(await enrolled(profileAt(profile, issuer), { afresh, wait, ask }, io))) throw new Error("not signed in. Run this again to go on waiting for the same link, or with --again for a new one if it was denied or ran out");
  await confirm(url, namespace, profile, io);
  return 0;
}
