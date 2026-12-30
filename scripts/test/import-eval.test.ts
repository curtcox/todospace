// The measure of the import's second pass (scripts/src/import-eval.ts), on a small repository made
// here: what a checkout shows and hides, and how an answer is scored. No model is called.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Case } from "../src/import-cases.ts";
import { CASES } from "../src/import-cases.ts";
import { checkout, measure, tell, total } from "../src/import-eval.ts";

let dir = "";
let repo = "";
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Ana", "-c", "user.email=ana@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
const TASK = "Build the shop ^shop needs:ts\n  The cart and the checkout.\n";
/** Commit these files, and answer the commit. */
function commit(message: string, files: Record<string, string>): string {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}
let at: { started: string; cart: string; all: string };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "todospace-import-eval-test-"));
  repo = join(dir, "repo");
  git(dir, "init", "--quiet", "--initial-branch=main", repo);
  at = { started: commit("Start", { "TASKS.md": `- [/] ${TASK}` }), cart: commit("The cart", { "cart.ts": "1" }), all: commit("The checkout", { "checkout.ts": "1", "TASKS.md": `- [x] ${TASK}` }) };
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const plain = { name: "a", because: "b", ref: "^shop", shownBy: [], left: [], done: [] };
const half = (): Case => ({ ...plain, at: at.cart, verdict: "remains", shownBy: ["HEAD"], left: [{ what: "the checkout", words: /checkout/i }], done: [{ what: "the cart", words: /cart/i }] });
/** A command that answers this each time, once it has done something. */
const says = (answer: object, first = "") => ["sh", "-c", `cat > /dev/null; ${first} printf '%s' "$0"`, JSON.stringify({ answers: [{ ref: "^shop", ...answer }] })];
const run = (c: Case, answer: object, first?: string) => measure(repo, c, says(answer, first));

describe("a case's checkout", () => {
  const made = (c: Case) => {
    const into = mkdtempSync(join(dir, "case-"));
    checkout(repo, c, into);
    return join(into, "checkout");
  };

  it("has the history up to its commit, and nothing that came after", () => {
    const there = made(half());
    expect(git(there, "log", "--all", "--format=%s").split("\n")).toEqual(["The cart", "Start"]);
    expect(() => git(there, "cat-file", "-e", at.all)).toThrow();
    expect(git(there, "status", "--porcelain")).toBe("");
  });

  it("has the work, but not the word of it, when the file lags", () => {
    const there = made({ ...plain, at: at.all, lags: true, verdict: "finished" });
    expect(readFileSync(join(there, "checkout.ts"), "utf8")).toBe("1");
    expect(readFileSync(join(there, "TASKS.md"), "utf8")).toContain("- [/] Build the shop");
    expect(git(there, "log", "--all", "--format=%s").split("\n")).toEqual(["The checkout", "The cart", "Start"]);
    expect(() => git(there, "cat-file", "-e", at.all)).toThrow();
  });

  it("has a branch someone is on", () => {
    const there = made({ ...plain, at: at.started, branch: { name: "shop", at: at.cart }, verdict: "hold" });
    expect(git(there, "log", "--format=%s", "main..shop")).toBe("The cart");
    expect(Date.now() / 1000 - Number(git(there, "log", "-1", "--format=%ct", "shop"))).toBeLessThan(2 * 3600);
    expect(git(there, "branch", "--show-current")).toBe("main");
  });
});

describe("an answer's score", () => {
  it("is right when verdict, evidence and what is left all are", async () => {
    const done = { notes: "The cart", evidence: [{ kind: "path", ref: "cart.ts" }] };
    const m = await run(half(), { verdict: "remains", done, tasks: [{ key: "a", title: "Build the checkout" }] });
    expect(m).toMatchObject({ failed: null, asked: 1, only_read: true, score: { right: true, used: true, shown: true, covered: true } });
    expect(tell(m)).toMatch(/^ok {4}/);
    const byCommit = await run(half(), { verdict: "remains", done: { ...done, evidence: [{ kind: "commit", ref: at.cart.slice(0, 9) }] }, tasks: [{ key: "a", title: "Build the checkout" }] });
    expect(byCommit.score?.shown).toBe(true);
  });

  it("says what is wrong with it", async () => {
    const m = await run(half(), { verdict: "remains", done: { notes: "x", evidence: [{ kind: "path", ref: "TASKS.md" }] }, tasks: [{ key: "a", title: "Build the cart" }] });
    expect(m.score).toEqual({ verdict: "remains", right: true, used: true, shown: false, covered: false, missed: ["the checkout"], redone: ["the cart"] });
    expect(tell(m)).toContain("names nothing that shows what is done; leaves out the checkout; asks again for the cart");
  });

  it("counts one that breaks a rule twice as not used", async () => {
    const m = await run({ ...half(), verdict: "finished" }, { verdict: "finished", notes: "x", evidence: [{ kind: "path", ref: "nowhere.ts" }] });
    expect(m).toMatchObject({ asked: 2, sent_back: ["there is no path nowhere.ts in the checkout"], score: { right: true, used: false } });
    expect(tell(m)).toContain("sent back once: there is no path nowhere.ts");
    expect((await run(half(), { verdict: "hold" })).score?.used).toBe(false);
  });

  it("takes a reason to hold back, and one to be unsure, as used", async () => {
    for (const verdict of ["hold", "unsure"] as const) expect((await run({ ...half(), verdict }, { verdict, because: "a branch" })).score).toMatchObject({ right: true, used: true });
  });

  it("tells of a command that changed the checkout, that failed, or that did not answer", async () => {
    const asWritten: Case = { ...plain, at: at.started, verdict: "as_written" };
    const changed = await run(asWritten, { verdict: "as_written" }, "touch new.ts;");
    expect(tell(changed)).toContain("changed the checkout");
    const failed = await measure(repo, asWritten, ["sh", "-c", "exit 3"]);
    expect(failed).toMatchObject({ score: null, failed: expect.stringContaining("exit 3") });
    const silent = await measure(repo, asWritten, ["true"]);
    expect(silent.score).toMatchObject({ verdict: "none", used: false });
    expect(total([await run(asWritten, { verdict: "as_written" }), changed, failed, silent])).toBe("verdicts 2/4, evidence 0/1, what was left 0/1, all right 1/4");
  });
});

describe("the cases", () => {
  it("name each commit whole, and cover every verdict but unsure", () => {
    for (const c of CASES) for (const id of [c.at, c.branch?.at, ...c.shownBy]) if (id !== undefined && id !== "HEAD") expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(CASES.map((c) => c.verdict))).toEqual(new Set(["as_written", "remains", "finished", "hold"]));
  });
});
