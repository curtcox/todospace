// `todospace hashbin-key` (docs/results.md): make an API key at HashBin that may only publish, and give it to an
// organization (set_content_store), with an owner's approvals and neither website. The key stays in this process: it is
// never printed, written to a file, or put in a command's arguments. What asks for it is signed in for an hour, and out again at the end.
import { CONTENT_TYPE_HEADER, DAY_MS, HASHBIN_ORIGIN, JSON_MEDIA_TYPE, KEPT_MONTHS, MOST, ORGANIZATION_FIELD, SERVICE_NAME, WAIT_FIELD, audienceOf, defined, explain, isRecord, parseJson, rolesGive, type HttpMethod, type OperationName, type TodospaceClient } from "@todospace/spec";
import { CONNECTION_FLAGS, CONNECTION_USAGE, ENV, commandOperation, connect, instanceFrom, runDba, signedBy } from "./call.ts";
import { BadFlags, MOST_DOLLARS, bareFlag, dollarsFlag, flagName, parseFlags, textFlag, wholeFlag } from "./flags.ts";
import type { Io } from "./io.ts";
import { ENROLLMENT_TOKEN, called, credentialIn, enrolled, granting, profileAt, reach, waitFlag } from "./sign-in.ts";

/** The command. */
export const HASHBIN_KEY = "hashbin-key";
const FLAGS = { spend: "spend", keep: "keep_months", hashbin: "hashbin_url", replace: "replace", organization: ORGANIZATION_FIELD, wait: WAIT_FIELD } as const;
const TAKEN: ReadonlySet<string> = new Set([...Object.values(FLAGS), ...CONNECTION_FLAGS]);
/** What a credential must be allowed at HashBin to make a key, each time with its owner's approval. */
const MAKES_KEYS = { actions: ["hashbin:account"], require: { step_up: true } };
/** What takes the key here. */
const SETS_KEY = "set_content_store" satisfies OperationName;
/** The profile that credential is in, for this alone, and how long it lasts. */
const PROFILE = "hashbin-key";
const HOUR_S = "3600";
const WAIT_S = "600";
/** HashBin gives a key a year at most. */
const LASTS_DAYS = 364;
/** How long to leave between asking whether the owner has approved, unless HashBin says. */
const ASK_AGAIN_S = 3;

export const HASHBIN_KEY_USAGE = [
  `usage: todospace ${HASHBIN_KEY} [--organization <id>] [--spend <dollars>] [--keep-months <n>] [--replace] [--hashbin-url <address>] [--wait-s <seconds>] ${CONNECTION_USAGE.flags}`,
  "  For an owner: makes an API key at HashBin that may only publish, and gives it to the organization, so that",
  "  its members can publish long results and files there (docs/results.md). Prints what to approve at",
  "  devicebasedauth.org, three times, and never the key. Your account there must be linked to one at HashBin.",
  `  --organization  Whose results are published with it (default $${ENV.organization})`,
  `  --spend         The most it may spend in a month, in dollars, from 1 to ${String(MOST_DOLLARS)} (default 1)`,
  `  --keep-months   For how long what is published is kept (default as it was, or ${String(KEPT_MONTHS.default)})`,
  `  --replace       Take the place of the key there is: one ends after ${String(LASTS_DAYS)} days`,
  `  --hashbin-url   The HashBin the instance publishes at (default ${HASHBIN_ORIGIN})`,
  `  --wait-s        How long to wait for each of the first two approvals (default ${WAIT_S})`,
  ...CONNECTION_USAGE.lines,
];

/** The flags, checked before anything is asked or made. */
function asked(argv: readonly string[], io: Io) {
  const { flags, positional, command } = parseFlags(argv);
  const stray = [...flags.keys()].find((f) => !TAKEN.has(f));
  if (stray !== undefined) throw new BadFlags(`${HASHBIN_KEY} has no --${flagName(stray)}: see todospace help ${HASHBIN_KEY}`);
  if (positional.length > 0 || command.length > 0) throw new BadFlags(HASHBIN_KEY_USAGE[0]);
  const organization = textFlag(flags, FLAGS.organization) ?? io.env?.[ENV.organization];
  if (!organization) throw new BadFlags(`Name the organization with --${FLAGS.organization} or $${ENV.organization}`);
  const spend = dollarsFlag(flags, FLAGS.spend) ?? "1";
  const keep = wholeFlag(flags, FLAGS.keep, "months", KEPT_MONTHS.max);
  const hashbin = textFlag(flags, FLAGS.hashbin) ?? HASHBIN_ORIGIN;
  if (!URL.canParse(hashbin)) throw new BadFlags(`--hashbin-url must be an address, such as ${HASHBIN_ORIGIN}: ${hashbin}`);
  return { flags, organization, spend: Number(spend), keep: keep === undefined ? undefined : Number(keep), hashbin: new URL(hashbin).origin, replace: bareFlag(flags, FLAGS.replace), wait: waitFlag(flags) ?? WAIT_S };
}

/** Stop unless whoever calls may give the organization a key: one that nobody can use should not be made. */
async function requireOwner(client: TodospaceClient, organization: string): Promise<void> {
  const needs = commandOperation(SETS_KEY)?.op.scope;
  if (!needs) throw new Error(`${SETS_KEY} names no scope`);
  const [me, { organizations }] = [await client.call("whoami", {}), await client.call("list_my_organizations", {})];
  const roles = organizations.find((o) => o.id === organization)?.roles ?? [];
  if (!rolesGive(roles, needs)) throw new Error(`${me.display_name} is no owner of ${organization}, and only an owner may give it a key`);
  if (!me.scopes.includes(needs)) throw new Error(`the credential used here is not for ${needs}, which giving a key needs: name a dba profile of the owner's own with --dba`);
}

/** Ask HashBin for a key until its owner has approved. */
async function makeKey(hashbin: string, spend: number, issuer: string, wait: string, io: Io): Promise<{ key: string; id: string }> {
  const url = `${hashbin}/api/auth/apikeys`;
  const host = audienceOf(hashbin);
  const method = "POST" satisfies HttpMethod;
  const body = JSON.stringify({
    name: `${SERVICE_NAME} long results`,
    scopes: ["content:write"],
    caveats: { monthly_spend_limit_cents: spend * 100, max_upload_bytes: MOST.file_bytes },
    expires_at: new Date(Date.now() + LASTS_DAYS * DAY_MS).toISOString(),
  });
  const until = Date.now() + Number(wait) * 1000;
  for (let told = false; ; told = true) {
    const headers = { ...(await signedBy(PROFILE, io)(method, url)), [CONTENT_TYPE_HEADER]: JSON_MEDIA_TYPE };
    const res = await (io.fetch ?? fetch)(url, { method, headers, body });
    const answer = parseJson(await res.text());
    const said = isRecord(answer) ? answer : {};
    if (res.ok && typeof said.api_key === "string") return { key: said.api_key, id: String(said.key_id) };
    const code = said.code ?? said.error;
    if (code === "online_required") throw new Error(`${host} can't ask for your approval: whoever runs it has not given it a key for ${audienceOf(issuer)}. Make the API key on its website instead, with only content:write and a monthly limit, and give it in Settings`);
    // Only while it waits does it say what for. Nothing else that it answers holds a key, so its reason may be shown.
    if (!isRecord(said.gate_request)) throw new Error(`${host} made no key (HTTP ${String(res.status)}): ${[code, said.message].filter((x) => typeof x === "string").join(": ")}`);
    const { retry_after } = said.gate_request;
    const pause = (typeof retry_after === "number" && retry_after > 0 ? retry_after : ASK_AGAIN_S) * 1000;
    if (Date.now() + pause > until) throw new Error(`${host} made no key: nobody approved it in time. Run this again`);
    if (!told) io.err(`waiting for an approval of ${MAKES_KEYS.actions.join()} for ${host}, which makes the key: ${issuer}/app.html#approvals`);
    await new Promise((done) => setTimeout(done, pause));
  }
}

export async function hashbinKeyCommand(argv: readonly string[], given: Io): Promise<number> {
  const { flags, organization, spend, keep, hashbin, replace, wait } = asked(argv, given);
  // With a token in the environment, dba would enroll by that in place of asking.
  const io: Io = { ...given, env: { ...given.env, [ENROLLMENT_TOKEN]: undefined } };
  const { methods, issuer } = await reach(instanceFrom(flags, io).url, io);
  if (methods.includes("localdev")) throw new Error("this instance is in local mode, which publishes nothing: any text will do as a key, with todospace set-content-store --key");
  const client = connect(flags, io);
  await requireOwner(client, organization);
  const { store } = await client.call("get_content_store", { organization });
  if (store !== null && !replace) throw new Error(`${organization} has a HashBin key, set ${store.set_at}. To put a new one in its place, run this again with --replace`);

  const profile = profileAt(PROFILE, issuer);
  // Installs dba where there is none.
  await credentialIn(PROFILE, io);
  io.err(`First, approve that this machine may ask ${audienceOf(hashbin)} for a key. That lasts an hour, and each use needs your approval.`);
  const ask = ["--aud", audienceOf(hashbin), ...called(`one HashBin key for ${SERVICE_NAME}`), ...granting(HOUR_S, [MAKES_KEYS])];
  if (!(await enrolled(profile, { afresh: true, wait, ask }, io))) throw new Error("not approved, so no key was made. Run this again for a new link");
  try {
    const { key, id } = await makeKey(hashbin, spend, issuer, wait, io);
    io.out(`HashBin made the key ${id}: it may only publish, and spend $${String(spend)} a month, for ${String(LASTS_DAYS)} days.`);
    try {
      await client.call(SETS_KEY, { organization, key, ...defined({ keep_months: keep ?? store?.keep_months }) });
    } catch (e) {
      throw new Error(`${organization} did not take the key: ${explain(e)}. Nobody has it, so revoke ${id} at ${hashbin}/api-keys, then run this again`);
    }
    io.out(`${organization} has tried it, and keeps it encrypted.${store === null ? "" : ` The key it had still works: revoke it at ${hashbin}/api-keys.`}`);
    return 0;
  } finally {
    await runDba(profile, "revoke", [], io, { quiet: true });
  }
}
