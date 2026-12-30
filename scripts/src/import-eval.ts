// ^import-eval: how well a model does the import's second pass (docs/import-eval.md). Each case is a
// checkout made from this repository's history, run through `todospace import --dry-run -- <command>`,
// and the answer is scored against what is known. It costs model calls, so it is run by hand:
// pnpm run import-eval -- [--json] [--case <name>] <command> [args...]
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "@todospace/spec";
import { main as todospace, type Runner } from "../../cli/src/cli.ts";
import { readPlan, type Plan } from "../../cli/src/plan.ts";
import { CASES, type Case, type Topic } from "./import-cases.ts";
import { ROOT } from "./local-worker.ts";

const FILE = "TASKS.md";
const HOUR_S = 3600;
/** Whoever makes the commits that a case needs and history does not have. */
const NOBODY = { GIT_AUTHOR_NAME: "Ana", GIT_AUTHOR_EMAIL: "ana@example.com", GIT_COMMITTER_NAME: "Ana", GIT_COMMITTER_EMAIL: "ana@example.com" };

const gitIn = (dir: string, env: Record<string, string> = {}) => (...args: string[]): string =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "advice.detachedHead=false", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 }).trim();

/** Make a case's checkout in an empty folder: what is there at that moment, and no object from after it, which would give the answer away. */
export function checkout(from: string, c: Case, dir: string): void {
  const [stage, there] = [join(dir, "stage"), join(dir, "checkout")];
  const format = gitIn(from)("rev-parse", "--show-object-format");
  for (const d of [stage, there]) gitIn(dir)("init", "--quiet", "--initial-branch=main", `--object-format=${format}`, d);
  const staged = gitIn(stage);
  const commit = (tree: string, parent: string, like: string, date: string) => {
    const message = staged("log", "-1", "--format=%B", like);
    return gitIn(stage, { ...NOBODY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })("commit-tree", tree, "-p", parent, "-m", message);
  };
  staged("fetch", "--quiet", "--no-tags", from, c.at, ...(c.branch ? [c.branch.at] : []));
  let head = c.at;
  if (c.lags) {
    staged("read-tree", c.at);
    staged("update-index", "--cacheinfo", `100644,${staged("rev-parse", `${c.at}^:${FILE}`)},${FILE}`);
    head = commit(staged("write-tree"), `${c.at}^`, c.at, staged("log", "-1", "--format=%cI", c.at));
  }
  staged("update-ref", "refs/heads/main", head);
  if (c.branch) staged("update-ref", `refs/heads/${c.branch.name}`, commit(`${c.branch.at}^{tree}`, head, c.branch.at, `@${String(Math.floor(Date.now() / 1000) - HOUR_S)} +0000`));
  const git = gitIn(there);
  git("fetch", "--quiet", "--no-tags", "--update-head-ok", stage, "refs/heads/*:refs/heads/*");
  git("reset", "--quiet", "--hard", "main");
}

export interface Score {
  verdict: string;
  right: boolean;
  /** What the import made of the answer: whether its rules took it. */
  used: boolean;
  /** Whether it names something that does show what is done; null when nothing is to be shown. */
  shown: boolean | null;
  /** Whether its tasks are what was left, and only that; null when nothing was. */
  covered: boolean | null;
  /** What was left that no task covers. */
  missed: string[];
  /** What was done that a task asks for again. */
  redone: string[];
}

/** The answer to a case, as its command last gave it. */
function answerIn(printed: string | undefined, ref: string): Record<string, unknown> | null {
  try {
    const said: unknown = JSON.parse(printed ?? "");
    const answers: unknown = isRecord(said) ? said.answers : null;
    const own = Array.isArray(answers) ? answers.filter(isRecord).filter((a) => a.ref === ref) : [];
    return own.length === 1 ? (own[0] ?? null) : null;
  } catch {
    return null;
  }
}

const listIn = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const textOf = (...parts: unknown[]): string => parts.filter((p) => typeof p === "string").join("\n");
const names = (topics: readonly Topic[]): string[] => topics.map((t) => t.what);

/** What shows a case's work: its commits, and the files they changed. TASKS.md only says so. */
export function shownIn(checkoutDir: string, c: Case): string[] {
  const git = gitIn(checkoutDir);
  return c.shownBy.flatMap((id) => [git("rev-parse", id), ...git("diff-tree", "--no-commit-id", "--name-only", "-r", id).split("\n").filter((f) => f !== FILE)]);
}

/** Score what a command printed last for a case, and the plan that the import made of it. known: what shows its work. */
export function score(c: Case, printed: string | undefined, plan: Plan, known: readonly string[]): Score {
  const answer = answerIn(printed, c.ref);
  const verdict = typeof answer?.verdict === "string" ? answer.verdict : "none";
  const right = verdict === c.verdict;
  const out = plan.left_out.find((t) => t.ref === c.ref);
  const used = answer !== null && (typeof answer.because === "string" ? out?.why[0]?.endsWith(answer.because) === true : out === undefined);
  const evidence = listIn(verdict === "finished" ? answer?.evidence : isRecord(answer?.done) ? answer.done.evidence : []).flatMap((e) => (typeof e.ref === "string" ? [e.ref] : []));
  const shows = (ref: string) => known.some((k) => ref === k || (/^[0-9a-f]{7,}$/.test(ref) && k.startsWith(ref)));
  // Left out of the tasks is what a wrong verdict leaves out too: nothing covers it.
  const tasks = verdict === "remains" ? listIn(answer?.tasks) : [];
  const missed = names(c.left.filter((t) => !tasks.some((task) => t.words.test(textOf(task.title, task.body)))));
  const redone = names(c.done.filter((t) => tasks.some((task) => t.words.test(textOf(task.title)))));
  return {
    verdict,
    right,
    used,
    shown: known.length === 0 ? null : evidence.some(shows),
    covered: c.left.length === 0 ? null : missed.length + redone.length === 0,
    missed,
    redone,
  };
}

export interface Measured {
  name: string;
  expected: string;
  /** Why there is no score. */
  failed: string | null;
  score: Score | null;
  /** How often it was asked: twice when an answer broke a rule. */
  asked: number;
  /** What was wrong with its first answer, when it was asked again. */
  sent_back: string[];
  seconds: number;
  /** Whether it left the checkout as it was, as it is told to. */
  only_read: boolean;
  answer: Record<string, unknown> | null;
}

/** What a question asked again says was wrong with the answer to it. */
function problemsIn(questions: string): string[] {
  const said: unknown = JSON.parse(questions);
  return listIn(isRecord(said) ? said.questions : null).flatMap((q) => (Array.isArray(q.problems_with_your_last_answer) ? q.problems_with_your_last_answer.map(String) : []));
}

/** Run one case in a folder of its own. */
export async function measure(from: string, c: Case, command: readonly string[]): Promise<Measured> {
  const dir = mkdtempSync(join(tmpdir(), "todospace-import-eval-"));
  try {
    checkout(from, c, dir);
    const there = join(dir, "checkout");
    const git = gitIn(there);
    const state = () => [git("status", "--porcelain"), git("for-each-ref"), git("rev-parse", "HEAD")].join("\n");
    const before = state();
    const printed: string[] = [];
    let sentBack: string[] = [];
    let ms = 0;
    const run: Runner = (given, env, stdin) =>
      new Promise((resolve, reject) => {
        const own = given[0] !== "git";
        if (own && printed.length > 0) sentBack = problemsIn(stdin);
        const started = Date.now();
        const child = spawn(given[0] ?? "", given.slice(1), { cwd: there, env, stdio: ["pipe", "pipe", own ? "inherit" : "ignore"] });
        let stdout = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
        child.stdin.on("error", () => undefined).end(stdin);
        child.on("error", reject).on("close", (code) => {
          if (own) {
            ms += Date.now() - started;
            printed.push(stdout);
          }
          resolve({ code, stdout });
        });
      });
    const [out, err]: [string[], string[]] = [[], []];
    const flags = ["--dry-run", "--source", "example.com/team/todospace TASKS.md", ...(c.needs === undefined ? [] : ["--needs", c.needs])];
    const code = await todospace(["import", join(there, FILE), ...flags, "--", ...command], { out: (l) => out.push(l), err: (l) => err.push(l), env: process.env, run });
    const last = printed.at(-1);
    return {
      name: c.name,
      expected: c.verdict,
      failed: code === 0 ? null : (err.at(-1) ?? "the import failed"),
      score: code === 0 ? score(c, last, readPlan(out.join("\n")), shownIn(there, c)) : null,
      asked: printed.length,
      sent_back: sentBack,
      seconds: Math.round(ms / 1000),
      only_read: state() === before,
      answer: answerIn(last, c.ref),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether nothing is wrong with it. */
const clean = ({ score: s, only_read }: Measured): boolean => s !== null && s.right && s.used && s.shown !== false && s.covered !== false && only_read;

/** What came of a case, in a line. */
export function tell(m: Measured): string {
  const s = m.score;
  const wrong = s === null ? [m.failed ?? "no score"] : [
    ...(s.right ? [] : [`said ${s.verdict}, not ${m.expected}`]),
    ...(s.used ? [] : ["its answer broke a rule, so was not used"]),
    ...(s.shown === false ? ["names nothing that shows what is done"] : []),
    ...s.missed.map((w) => `leaves out ${w}`),
    ...s.redone.map((w) => `asks again for ${w}`),
  ];
  if (!m.only_read) wrong.push("changed the checkout");
  const again = m.sent_back.length > 0 ? ` [sent back once: ${m.sent_back.join("; ")}]` : "";
  return `${clean(m) ? "ok   " : "WRONG"} ${m.name} (${m.expected}, asked ${String(m.asked)}, ${String(m.seconds)} s)${wrong.length > 0 ? `: ${wrong.join("; ")}` : ""}${again}`;
}

export function total(all: readonly Measured[]): string {
  const of = (is: (s: Score) => boolean | null) => {
    const scored = all.map((m) => (m.score === null ? false : is(m.score))).filter((x) => x !== null);
    return `${String(scored.filter(Boolean).length)}/${String(scored.length)}`;
  };
  return `verdicts ${of((s) => s.right)}, evidence ${of((s) => s.shown)}, what was left ${of((s) => s.covered)}, all right ${String(all.filter(clean).length)}/${String(all.length)}`;
}

/** Exit 0 once every case has run, whatever its score: it is a measure, not a check. */
async function main(argv: readonly string[]): Promise<number> {
  const args = argv[0] === "--" ? argv.slice(1) : [...argv];
  let [json, only]: [boolean, string | undefined] = [false, undefined];
  for (;;) {
    if (args[0] === "--json") [json] = [true, args.shift()];
    else if (args[0] === "--case") [, only] = args.splice(0, 2);
    else break;
  }
  const cases = CASES.filter((c) => only === undefined || c.name === only);
  if (args.length === 0 || cases.length === 0) {
    process.stderr.write(`usage: pnpm run import-eval -- [--json] [--case <${CASES.map((c) => c.name).join("|")}>] <command> [args...]\n`);
    return 2;
  }
  const all: Measured[] = [];
  for (const c of cases) {
    const m = await measure(ROOT, c, args);
    all.push(m);
    process.stderr.write(`${tell(m)}\n`);
  }
  process.stderr.write(`${total(all)}\n`);
  if (json) process.stdout.write(`${JSON.stringify(all, null, 2)}\n`);
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
