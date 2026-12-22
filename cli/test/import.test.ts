// `todospace import` and its second pass (cli/src/review.ts), with a scripted command and a
// stand-in server. e2e/tests/import.spec.ts runs the real thing on a real checkout.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InputOf, ReplyOf } from "@todospace/spec";
import { main, type Runner } from "../src/cli.ts";
import { repositoryOf, settleNeeds } from "../src/import.ts";
import { mapTasks } from "../src/map.ts";
import { planOf, readPlan } from "../src/plan.ts";
import { review, type Answer } from "../src/review.ts";
import { readTasklines } from "../src/tasklines.ts";

const FILE = `- @ana can:ts,docs
- @ops can:ops

- [x] Choose ^choose done:2027-01-01
- [/] Build the shop ^shop needs:ts who:ana est:5d !high after:choose
  The cart and the checkout.
- [ ] Open it ^open after:shop who:ops
- [ ] Write it up ^write who:ana
- [ ] Celebrate after:open
`;
const list = readTasklines(FILE, "2027-01-02");
const mapped = mapTasks(list, "example");
const COMMIT = { kind: "commit", ref: "abc1234" } as const;

/** Review the file with these answers, a list for each round. */
async function reviewed(...rounds: (readonly unknown[] | string)[]) {
  const asked: { questions: { ref: string; allowed_verdicts: string[]; problems_with_your_last_answer?: string[] }[] }[] = [];
  const result = await review(mapped, list, {
    ask: async (q) => {
      asked.push(JSON.parse(q));
      const answers = rounds[asked.length - 1] ?? [];
      return typeof answers === "string" ? answers : JSON.stringify({ answers });
    },
    exists: async (e) => e.ref === COMMIT.ref,
  });
  return { asked, ...result, plan: planOf(result, list, "example", []) };
}
const settleWrite: Answer = { ref: "^write", verdict: "as_written", needs: ["docs"] };
const ref = (t: { ref: string }) => t.ref;

describe("the review", () => {
  it("asks only what is in doubt, and leaves the unsettled out with what waits for it", async () => {
    const r = await reviewed([]);
    expect(r.asked.map((a) => a.questions.map((q) => [q.ref, q.allowed_verdicts.length]))).toEqual([[["^shop", 5], ["^write", 2]], [["^shop", 5], ["^write", 2]]]);
    expect(r.asked[1]?.questions[0]?.problems_with_your_last_answer).toEqual(["there is no answer for it"]);
    expect(r.plan.send).toEqual([]);
    expect(r.plan.left_out.map((t) => [t.ref, t.why.at(-1)])).toEqual([
      ["^shop", expect.stringContaining("in progress")],
      ["^open", "it waits for ^shop, left out"],
      ["^write", expect.stringContaining("perhaps ")],
      ["> Celebrate", "it waits for ^open, left out"],
    ]);
  });

  it("one task left takes the original's place and reference, and says what is done", async () => {
    const r = await reviewed([settleWrite, { ref: "^shop", verdict: "remains", done: { notes: "The cart", evidence: [COMMIT] }, tasks: [{ key: "c", title: "Build the checkout", est_h: 8 }] }]);
    expect(r.asked).toHaveLength(1);
    expect(r.plan.left_out).toEqual([]);
    expect(r.plan.send.map((t) => [t.ref, t.after])).toEqual([["^shop", []], ["^open", ["^shop"]], ["^write", []], ["> Celebrate", ["^open"]]]);
    expect(r.plan.send[0]?.task).toEqual({ title: "Build the checkout", body: "The cart and the checkout.\n\nAlready done: The cart\nShown by: commit abc1234", needs: ["ts"], importance: 4, est: { p50: 8 }, external: { source: "example", id: "^shop" } });
    expect(r.plan.send[2]).toMatchObject({ task: { needs: ["docs"] }, notes: ["needs docs: the review said so"] });
  });

  it("several are waited for by the original, under references of their own", async () => {
    const r = await reviewed([settleWrite, { ref: "^shop", verdict: "remains", tasks: [{ key: "pay", title: "Pay", needs: ["ts", "Ops"], after: ["cart"] }, { key: "cart", title: "Cart" }] }]);
    expect(r.plan.send.map((t) => [t.ref, t.after])).toEqual([["^shop/cart", []], ["^write", []], ["^shop/pay", ["^shop/cart"]], ["^shop", ["^shop/pay", "^shop/cart"]], ["^open", ["^shop"]], ["> Celebrate", ["^open"]]]);
    expect(r.plan.send.find((t) => t.ref === "^shop/pay")?.task).toMatchObject({ needs: ["ts", "ops"], importance: 4, body: "Part of: Build the shop", external: { id: "^shop/pay" } });
    expect(r.plan.send.find((t) => t.ref === "^shop")?.task).not.toHaveProperty("est");
  });

  it("a finished task is not sent, and what waited for it is free", async () => {
    const r = await reviewed([settleWrite, { ref: "^shop", verdict: "finished", notes: "All of it", evidence: [COMMIT] }]);
    expect(r.plan.finished).toEqual([{ ref: "^shop", title: "Build the shop", notes: "All of it", evidence: [COMMIT] }]);
    expect(r.plan.send.map((t) => [t.ref, t.after])).toEqual([["^open", []], ["^write", []], ["> Celebrate", ["^open"]]]);
  });

  it("holds back what someone is working on, and does not ask again", async () => {
    const r = await reviewed([settleWrite, { ref: "^shop", verdict: "hold", because: "branch shop-2 is a day old" }]);
    expect(r.asked).toHaveLength(1);
    expect(r.plan.left_out[0]?.why[0]).toBe("someone seems to be working on it: branch shop-2 is a day old");
  });

  const shop = (answer: object) => [settleWrite, { ref: "^shop", ...answer }];
  const task = { key: "a", title: "A" };
  it.each([
    ["evidence that is not there", shop({ verdict: "finished", notes: "x", evidence: [{ kind: "path", ref: "nowhere.ts" }] }), "there is no path nowhere.ts"],
    ["no evidence", shop({ verdict: "finished", notes: "x" }), "evidence"],
    ["a reference to nothing", shop({ verdict: "remains", tasks: [{ ...task, after: ["^choose"] }] }), "waits for ^choose, which is no key"],
    ["a loop", shop({ verdict: "remains", tasks: [{ ...task, after: ["^open"] }] }), "would wait for each other"],
    ["a key used twice", shop({ verdict: "remains", tasks: [task, task] }), "the same key"],
    ["a title todospace refuses", shop({ verdict: "remains", tasks: [{ ...task, title: " " }] }), "title"],
    ["fewer needs than the task says", shop({ verdict: "as_written", needs: ["docs"] }), "leaves out ts"],
    ["two answers", [...shop({ verdict: "as_written" }), { ref: "^shop", verdict: "unsure", because: "x" }], "more than one answer"],
    ["needs still in doubt", [{ ref: "^shop", verdict: "as_written" }, { ref: "^write", verdict: "as_written" }], "must say what it needs"],
    ["a verdict not offered", [{ ref: "^shop", verdict: "as_written" }, { ref: "^write", verdict: "finished", notes: "x", evidence: [COMMIT] }], "may be only as_written or unsure"],
    ["something other than JSON", "Sure! Here you go.", "not JSON"],
  ])("sends back %s once, with why", async (_name, answers, why) => {
    const r = await reviewed(answers, [settleWrite, { ref: "^shop", verdict: "as_written" }]);
    expect(r.asked).toHaveLength(2);
    expect(r.asked[1]?.questions.flatMap((q) => q.problems_with_your_last_answer).join("\n")).toContain(why);
    expect(r.plan.left_out).toEqual([]);
  });
});

describe("what remains of a task with a deadline", () => {
  it("must say of each part whether it keeps it; one alone does unless it says not", async () => {
    const due = readTasklines("- [/] Launch ^launch due:2027-01-31\n", "2027-01-02");
    const run = async (tasks: object[]) => {
      let asked = 0;
      const r = await review(mapTasks(due, "example"), due, { ask: async () => (asked++, JSON.stringify({ answers: [{ ref: "^launch", verdict: "remains", tasks }] })), exists: async () => true });
      return { asked, why: r.unsettled.get("^launch"), curves: r.tasks.map((t) => [t.ref, t.task.value_curve?.kind]) };
    };
    const [a, b] = [{ key: "a", title: "A" }, { key: "b", title: "B" }];
    expect(await run([{ ...a, keeps_deadline: true }, b])).toMatchObject({ asked: 2, why: [expect.stringContaining("b must say keeps_deadline")] });
    expect((await run([{ ...a, keeps_deadline: true }, { ...b, keeps_deadline: false }])).curves).toEqual([["^launch/a", "deadline"], ["^launch/b", undefined], ["^launch", "deadline"]]);
    expect((await run([a])).curves).toEqual([["^launch", "deadline"]]);
    expect((await run([{ ...a, keeps_deadline: false }])).curves).toEqual([["^launch", undefined]]);
  });
});

describe("the plan", () => {
  it("can be read back, changed, and is refused when a change breaks it", async () => {
    const { plan } = await reviewed([settleWrite, { ref: "^shop", verdict: "as_written" }]);
    expect(readPlan(JSON.stringify(plan))).toEqual(plan);
    const [first, ...rest] = plan.send;
    expect(() => readPlan(JSON.stringify({ ...plan, send: rest }))).toThrow("^open waits for ^shop, which is not in send");
    expect(() => readPlan(JSON.stringify({ ...plan, send: [first, first] }))).toThrow("the same ref twice");
    expect(() => readPlan(JSON.stringify({ ...plan, send: [{ ...first, ref: "^other" }] }))).toThrow("task.external");
    expect(() => readPlan(JSON.stringify({ ...plan, send: [{ ...first, task: {} }] }))).toThrow("title");
    expect(() => readPlan("{")).toThrow("not JSON");
  });
});

describe("--needs", () => {
  it("settles the doubt about a task, or about every task of an assignee, and refuses a name that settles nothing", () => {
    const needsOf = (said: [string, string[]][]) => settleNeeds(mapped, new Map(said)).find((t) => t.ref === "^write");
    expect(needsOf([["^write", ["docs"]]])).toMatchObject({ task: { needs: ["docs"] }, questions: [], added: [{ name: "docs" }] });
    expect(needsOf([["@ana", ["ts"]]])).toMatchObject({ task: { needs: ["ts"] }, questions: [] });
    expect(() => needsOf([["@zed", ["ts"]]])).toThrow("@zed");
  });
});

describe("repositoryOf", () => {
  it.each([
    ["https://github.com/team/repo.git", "github.com/team/repo"],
    ["https://user:secret@GitHub.com/team/repo", "github.com/team/repo"],
    ["ssh://git@git.example.com:2222/team/repo.git/", "git.example.com/team/repo"],
    ["git@github.com:team/repo.git", "github.com/team/repo"],
    ["../repo", null],
    ["C:\\work\\repo", null],
    ["/srv/repo.git", null],
  ])("%s", (remote, want) => {
    expect(repositoryOf(remote)).toBe(want);
  });
});

describe("todospace import", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "todospace-import-"));
    writeFileSync(join(dir, "TASKS.md"), `- [x] Old ^old done:2027-01-01\n${Array.from({ length: 120 }, (_, i) => `- [ ] Task ${String(i)} ^t${String(i)}${i === 0 ? " after:t119" : ""}\n`).join("")}`);
  });
  afterAll(() => {
    rmSync(dir, { recursive: true });
  });

  type Call = { dry: boolean; tasks: InputOf<"report_needed">["tasks"] };
  /** The command against a server that has these references already, failing from the given call on. */
  async function run(args: string[], { has = {}, failFrom = Infinity }: { has?: Record<string, ReplyOf<"report_needed">["created"][number]["state"]>; failFrom?: number } = {}) {
    const [out, err, calls]: [string[], string[], Call[]] = [[], [], []];
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
      const { tasks } = JSON.parse(String(init?.body)) as Call;
      calls.push({ dry: String(url).includes("dry_run=true"), tasks });
      if (calls.length > failFrom) return Response.json({ error: { code: "forbidden", message: "no" } }, { status: 403 });
      return Response.json({ created: tasks.map((t) => ({ id: `tsk_${t.external?.id.slice(1) ?? ""}`, key: t.key ?? null, existing: Object.hasOwn(has, t.external?.id ?? ""), state: has[t.external?.id ?? ""] ?? "open", possible_duplicate_of: null })) });
    };
    const git: Runner = async (command) => ({ code: command.includes("rev-parse") ? 0 : 1, stdout: `${dir}\n` });
    const code = await main(["import", ...args], { out: (l) => out.push(l), err: (l) => err.push(l), env: { TODOSPACE_URL: "https://todospace.test", TODOSPACE_AS: "ana", TODOSPACE_ORG: "org_test" }, fetch, run: git });
    return { code, out, err: err.join("\n"), calls };
  }

  it("sends a hundred at a time, prerequisites first, and says what was there and what differs", async () => {
    const r = await run([join(dir, "TASKS.md"), "--source", "example", "--queue", "docs", "--tag", "imported"], { has: { "^t1": "done", "^old": "leased" } });
    expect(r.code).toBe(0);
    expect(r.calls.map((c) => [c.dry, c.tasks.length])).toEqual([[false, 100], [false, 20], [true, 1]]);
    expect(r.calls[0]?.tasks[0]).toEqual({ key: "t0", title: "Task 1", queue: "docs", tags: ["imported"], external: { source: "example", id: "^t1" } });
    // Task 0 waits for the last, so it comes after it.
    expect(r.calls[1]?.tasks.at(-1)).toMatchObject({ title: "Task 0", after: ["t18"] });
    expect(r.out[0]).toBe("^t1: already there as tsk_t1, done");
    expect(r.err).toContain("^old: finished in example, but tsk_old is leased: it was not closed");
    expect(r.err).toContain("119 created, 1 already there, 0 left out.");
  });

  it("stopped part way, says so, and names by id what earlier calls made", async () => {
    expect(await run([join(dir, "TASKS.md"), "--source", "example"], { failFrom: 1 })).toMatchObject({ code: 1, err: expect.stringContaining("100 of 120 tasks were sent") });
  });

  it("a dry run calls nothing, and its plan is sent as it is", async () => {
    const dry = await run([join(dir, "TASKS.md"), "--source", "example", "--dry-run"]);
    expect(dry).toMatchObject({ code: 0, calls: [] });
    const plan = JSON.parse(dry.out.join("\n")) as { send: { ref: string }[] };
    writeFileSync(join(dir, "plan.json"), JSON.stringify({ ...plan, send: plan.send.filter((t) => ["^t0", "^t119"].includes(ref(t))).reverse() }));
    const sent = await run(["--plan", join(dir, "plan.json"), "--json"]);
    expect(sent.calls[0]?.tasks.map((t) => [t.title, t.after])).toEqual([["Task 119", undefined], ["Task 0", ["t0"]]]);
    expect(JSON.parse(sent.out.join("\n"))).toMatchObject({ source: "example", tasks: [{ ref: "^t119", existing: false }, { ref: "^t0" }], left_out: [] });
  });

  it("refuses what it can't use before it sends anything", async () => {
    for (const [args, why] of [
      [["--nope"], "import does not take --nope"],
      [["a.md", "b.md"], "import does not take b.md"],
      [["--plan", "p.json", "--queue", "docs"], "without --queue"],
    ] as const) expect(await run([...args])).toMatchObject({ code: 2, calls: [], err: expect.stringContaining(why) });
    expect(await run([join(dir, "TASKS.md")])).toMatchObject({ code: 1, calls: [], err: expect.stringContaining("name it with --source") });
    expect(await run([join(dir, "TASKS.md"), "--source", "example", "--queue", "No Such"])).toMatchObject({ code: 1, calls: [], err: expect.stringContaining("--queue") });
  });
});
