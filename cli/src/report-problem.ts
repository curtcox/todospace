// `todospace report-problem` (docs/problem-reports.md): tell the people who run an instance that something is wrong.
// It prints exactly what would be sent and asks; without a person at the terminal it does nothing.
import { arch, platform } from "node:os";
import { SERVICE_NAME, SPEC_VERSION, createClient, defined } from "@todospace/spec";
import { Reporter } from "@todospace/spec/reporter";
import { ENV, REPORT_PROBLEM } from "./call.ts";
import { BadFlags, flagName, parseFlags, textFlag } from "./flags.ts";
import type { Io } from "./io.ts";

export { REPORT_PROBLEM } from "./call.ts";
const FLAGS = { url: "url", code: "code", request: "request" } as const;

export const REPORT_PROBLEM_USAGE = [
  `usage: todospace ${REPORT_PROBLEM} [--url <address>] [--code <code>] [--request <id>]`,
  "  Tells the people who run an instance that something is wrong, if they take reports. It asks what went wrong,",
  "  shows exactly what would be sent, and sends it only when you say so. Only they can read it. It needs no sign-in, and",
  "  a person at a terminal: a script or an agent is never asked, and nothing is sent.",
  `  --url      The instance's address (default $${ENV.url})`,
  "  --code     The error's code, if a call failed",
  "  --request  The id of the request that failed, which finds it in their logs",
];

const yes = (answer: string): boolean => /^y(es)?$/i.test(answer.trim());

/** A flag that goes into the report as it is: only what an error's code or a request's id can be. */
function plain(flags: Map<string, string | true>, name: "code" | "request"): string | undefined {
  const text = textFlag(flags, name);
  if (text !== undefined && !/^[\w-]{1,64}$/.test(text)) throw new BadFlags(`--${name} takes letters, digits, _ and -: ${text}`);
  return text;
}

export async function reportProblemCommand(argv: readonly string[], io: Io): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const stray = [...flags.keys()].find((f) => !Object.hasOwn(FLAGS, f));
  if (stray !== undefined) throw new BadFlags(`${REPORT_PROBLEM} has no --${flagName(stray)}: see todospace help ${REPORT_PROBLEM}`);
  if (positional.length > 0 || command.length > 0) throw new BadFlags(`${REPORT_PROBLEM} takes only flags: it asks for the words`);
  const url = textFlag(flags, FLAGS.url) ?? io.env?.[ENV.url];
  if (!url || !URL.canParse(url)) throw new BadFlags(`Set ${ENV.url}, or pass --url, to say which instance it is about`);
  const [code, request] = [plain(flags, FLAGS.code), plain(flags, FLAGS.request)];
  if (io.ask === undefined) throw new Error(`${REPORT_PROBLEM} needs a person at a terminal, who sees what is sent and agrees to it. Nothing was sent`);

  const { host } = new URL(url);
  const { problem_reports: reports } = await createClient({ baseUrl: url, ...defined({ fetch: io.fetch }) }).call("get_sign_in", {});
  // One deployed before there were any says nothing of them.
  if (!reports) {
    io.err(`The people who run ${host} take no problem reports.`);
    return 1;
  }
  const { to, relay, release } = reports;
  // Nothing is kept on this computer, so each run counts as another sender.
  const reporter = new Reporter({ app: `${SERVICE_NAME} CLI at ${host}`, version: release, topic: to.topic, key: to.key, relay, storage: null, ...defined({ fetch: io.fetch }) });
  reporter.step("CLI", { contract: SPEC_VERSION, node: process.version, system: `${platform()} ${arch()}` });
  if (code !== undefined || request !== undefined) reporter.error({ name: "Refused", message: code ?? "" }, { requestId: request ?? null });
  const built = reporter.build(await io.ask("What went wrong? "));
  io.err(built.text);
  io.err(`\nNothing has been sent yet. That is all that would be. Only the people who run ${host} can read it, and it is deleted after ${String(to.days)} days.`);
  if (!yes(await io.ask("Send it? [y/N] "))) {
    io.err("Not sent.");
    return 1;
  }
  const { id } = await reporter.send(built);
  io.out(`Sent. Its number is ${id}: quote it to ask about this, or to have it deleted.`);
  return 0;
}
