// The parts of the actions that need no instance: what each action.yml passes on, whose text is read,
// and what is written for GitHub. e2e/tests/actions.spec.ts runs them against one.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { EVIDENCE, validate, OPERATION_BY_NAME, type TodospaceClient } from "../../spec/src/index.ts";
import { clientFor } from "../src/call.ts";
import { artifactsOf } from "../src/artifacts.ts";
import { closedBy, done } from "../src/done.ts";
import { asText, jobFrom, type Env } from "../src/job.ts";
import { report } from "../src/report.ts";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "todospace-actions-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const ORG = "org_01JFM3Z8Q4T5V6W7X8Y9ZABCDE";
const task = (n: number) => `tsk_01JFM3Z8Q4T5V6W7X8Y9ZABCD${String(n)}`;
const GITHUB = { GITHUB_SERVER_URL: "https://github.example", GITHUB_REPOSITORY: "acme/site", GITHUB_WORKFLOW: "ci", GITHUB_JOB: "test", GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "2", GITHUB_REF: "refs/heads/main", GITHUB_SHA: "0f1e2d" };

/** A job, and what it wrote. */
function jobWith(env: Env, event: unknown = {}) {
  const files = { GITHUB_OUTPUT: join(dir, "output"), GITHUB_STEP_SUMMARY: join(dir, "summary"), GITHUB_EVENT_PATH: join(dir, "event") };
  writeFileSync(files.GITHUB_OUTPUT, "");
  writeFileSync(files.GITHUB_STEP_SUMMARY, "");
  writeFileSync(files.GITHUB_EVENT_PATH, JSON.stringify(event));
  const log: string[] = [];
  const job = jobFrom({ ...GITHUB, ...files, INPUT_ORGANIZATION: ORG, ...env }, (line) => log.push(line));
  return { job, log, output: () => readFileSync(files.GITHUB_OUTPUT, "utf8"), summary: () => readFileSync(files.GITHUB_STEP_SUMMARY, "utf8") };
}

/** A client that answers from a list, and what it was asked, each checked as the instance would. */
function clientAnswering(...replies: unknown[]) {
  const calls: { name: string; input: any }[] = [];
  const call = async (name: string, input: unknown) => {
    const op = OPERATION_BY_NAME.get(name);
    expect(op && validate(op.input, input).problems, name).toEqual([]);
    calls.push({ name, input });
    return replies.shift();
  };
  return { client: { call } as unknown as TodospaceClient, calls };
}

describe("each action.yml", () => {
  it.each(["todospace-report", "todospace-done"])("%s passes on every input it says it takes, and puts none in a command", (name) => {
    const yml = readFileSync(join(HERE, name, "action.yml"), "utf8");
    const [inputs = ""] = /^inputs:\n(?:(?: .*)?\n)+/m.exec(yml) ?? [];
    const names = [...inputs.matchAll(/^ {2}([a-z-]+):$/gm)].map((m) => m[1] ?? "");
    expect(names).toContain("organization");
    const passed = [...yml.matchAll(/^ {8}(INPUT_\w+): \$\{\{ inputs\.([a-z-]+) \}\}$/gm)].map((m) => [m[1], m[2]]);
    expect(passed).toEqual(names.map((n) => [`INPUT_${n.toUpperCase().replaceAll("-", "_")}`, n]));
    expect(yml.match(/^ +run: .*$/gm)?.join()).not.toContain("${{");
  });
});

describe("what a job writes for GitHub", () => {
  it("is one command to a line, and text that Markdown leaves alone", () => {
    const { job, log } = jobWith({});
    job.annotate("error", "100%\n::set-env name=X::y");
    expect(log).toEqual(["::error::100%25%0A::set-env name=X::y"]);
    expect(asText("[a](https://x)\n<img> @team")).toBe("&#91;a&#93;&#40;https://x&#41; &#60;img&#62; &#64;team");
    expect(() => {
      job.output("task", "a\nb=c");
    }).toThrow("more than one line");
  });
});

describe("whom it calls", () => {
  it("is an address that may be sent a credential", () => {
    for (const INPUT_URL of ["", "tasks.example.com", "http://tasks.example.com"]) expect(() => clientFor(jobWith({ INPUT_URL }).job)).toThrow("https address");
    expect(clientFor(jobWith({ INPUT_URL: "https://tasks.example.com" }).job)).toBeDefined();
  });
});

describe("files the job made", () => {
  const cid = (n: number) => `AAAAAAPo${"A".repeat(84)}${"AQgw"[n] ?? ""}A`;
  /** As hashbin-publish puts it out. */
  const url = (n: number, origin = "https://hashbin.org") => `${origin}/${cid(n)}`;
  const given = (artifacts: string) => artifactsOf(jobWith({ INPUT_ARTIFACTS: artifacts }).job);

  it("are linked by their content, and by the page that says which run made them", () => {
    const both = (n: number, origin = "https://hashbin.org") => [{ kind: "cid", ref: `t256:${cid(n)}` }, { kind: "url", ref: `${origin}/info/${cid(n)}` }];
    expect(given("")).toEqual([]);
    // As cid and url come out of hashbin-publish, and of a step that did not run.
    expect(given(`${cid(0)}\n\n  t256:${cid(1)}, ${url(2)} ${cid(0)}`)).toEqual([...both(0), ...both(1), ...both(2)]);
    const own = "https://bin.example.com";
    expect(given(url(3, own))).toEqual(both(3, own));
    // One whose CID holds it is kept nowhere.
    expect(given("AAAAAAACaGk")).toEqual([{ kind: "cid", ref: "t256:AAAAAAACaGk" }]);
  });

  it("are refused when they are something else, or too many", () => {
    for (const odd of ["dist/report.html", "https://hashbin.org/", cid(0).slice(0, -1), "prv_0123456789ABCDEF"]) expect(() => given(odd), odd).toThrow("hashbin-publish put out");
    const many = (n: number) => Array.from({ length: n }, (_, i) => `https://bin.example.com/${String(i)}/${cid(0)}`).join(" ");
    // As many as fit in what an instance takes, with the run and the commit.
    expect(validate(EVIDENCE, [{ kind: "url", ref: "https://x.example" }, { kind: "commit", ref: "abc123" }, ...given(many(24))]).problems).toEqual([]);
    expect(() => given(many(25))).toThrow("at most 24");
  });

  it("go with the run that failed, and with each task a merge finishes", async () => {
    const failed = clientAnswering({ created: [{ id: task(1), key: null, existing: false, state: "open", possible_duplicate_of: null }] }, {});
    await report(jobWith({ INPUT_ARTIFACTS: cid(0) }).job, failed.client);
    expect(failed.calls[1]?.input.evidence.slice(2)).toEqual(given(cid(0)));
    const closes = clientAnswering({}, {});
    const pull_request = { merged: true, title: "Both", body: `Closes-Task: ${task(1)} ${task(2)}`, html_url: "https://github.example/acme/site/pull/7", merge_commit_sha: "abc123" };
    await done(jobWith({ INPUT_ARTIFACTS: cid(0) }, { pull_request }).job, closes.client);
    expect(closes.calls.map((c) => c.input.evidence.slice(2))).toEqual([given(cid(0)), given(cid(0))]);
    // Before anything is finished.
    const none = clientAnswering();
    await expect(done(jobWith({ INPUT_ARTIFACTS: "report.html" }, { pull_request }).job, none.client)).rejects.toThrow("hashbin-publish put out");
    expect(none.calls).toEqual([]);
  });
});

describe("todospace-report", () => {
  const created = (id: string, state = "open", existing = false) => ({ created: [{ id, key: null, existing, state, possible_duplicate_of: null }] });

  it("reports the job that failed, with the run and the commit in a note", async () => {
    const { client, calls } = clientAnswering(created(task(1)), {});
    const { job, output } = jobWith({ INPUT_NEEDS: "ts, docs", INPUT_IMPORTANCE: "4" });
    await report(job, client);
    expect(calls[0]?.input.tasks).toEqual([expect.objectContaining({ title: "The job test of ci failed", needs: ["ts", "docs"], importance: 4, external: { source: "https://github.example/acme/site", id: "ci/test" } })]);
    expect(calls[1]).toMatchObject({ name: "add_note", input: { task: task(1), evidence: [{ kind: "url", ref: "https://github.example/acme/site/actions/runs/42/attempts/2" }, { kind: "commit", ref: "0f1e2d" }] } });
    expect(output()).toBe(`task=${task(1)}\ncreated=true\n`);
  });

  it("reports a problem that is back as a new task about the last one, and leaves a cancelled one be", async () => {
    const back = clientAnswering(created(task(1), "done", true), created(task(2), "done", true), created(task(3)), {});
    await report(jobWith({ INPUT_ID: "login" }).job, back.client);
    expect(back.calls.map((c) => c.input.tasks?.[0].external.id)).toEqual(["login", `login after ${task(1)}`, `login after ${task(2)}`, undefined]);
    expect(back.calls[2]?.input.tasks[0].related_to).toBe(task(2));

    const cancelled = clientAnswering(created(task(1), "cancelled", true));
    const { job, summary } = jobWith({ INPUT_TITLE: "<b>" });
    await report(job, cancelled.client);
    expect(cancelled.calls).toHaveLength(1);
    expect(summary()).toContain("was cancelled, so nothing was reported: &#60;b&#62;");
  });

  it("refuses an input that is not what it is to be", async () => {
    await expect(report(jobWith({ INPUT_IMPORTANCE: "high" }).job, clientAnswering().client)).rejects.toThrow("importance must be a number");
    await expect(report(jobWith({ INPUT_DRY_RUN: "yes" }).job, clientAnswering().client)).rejects.toThrow("dry-run must be true or false");
  });
});

describe("todospace-done", () => {
  it("reads what a description closes, a line at a time", () => {
    const text = `Fixes login.\r\n\r\nCloses-Task: ${task(1)}\r\ncloses-task: ${task(2)}, ${task(1)}\r\nSee Closes-Task: ${task(3)}\r\n<!-- example:\r\nCloses-Task: ${task(4)}\r\n-->\r\nCloses-Task: #12 $(id)`;
    expect(closedBy(text)).toEqual({ tasks: [task(1), task(2)], not: ["#12", "$(id)"] });
    expect(closedBy("")).toEqual({ tasks: [], not: [] });
    expect(closedBy(`<!--\nCloses-Task: ${task(1)}`).tasks).toEqual([]);
  });

  const merged = { merged: true, title: "Fix login", body: `Closes-Task: ${task(1)}`, html_url: "https://github.example/acme/site/pull/7", merge_commit_sha: "abc123" };

  it("finishes them once the pull request has merged, and only then", async () => {
    const { client, calls } = clientAnswering({ finished: task(1) });
    const { job, output } = jobWith({}, { pull_request: merged });
    await done(job, client);
    expect(calls).toEqual([{ name: "finish_task", input: { organization: ORG, task: task(1), notes: "Merged: Fix login", evidence: [{ kind: "url", ref: merged.html_url }, { kind: "commit", ref: "abc123" }] } }]);
    expect(output()).toBe(`finished=${task(1)}\n`);

    const closed = clientAnswering();
    await done(jobWith({}, { pull_request: { ...merged, merged: false } }).job, closed.client);
    await done(jobWith({}, { pull_request: { ...merged, body: null } }).job, closed.client);
    expect(closed.calls).toEqual([]);
    await expect(done(jobWith({}, { ref: "refs/heads/main" }).job, closed.client)).rejects.toThrow("when a pull request closes");
    await expect(done(jobWith({}, { pull_request: { ...merged, body: `Closes-Task: ${Array.from({ length: 51 }, (_, i) => `tsk_${String(i)}`).join(" ")}` } }).job, closed.client)).rejects.toThrow("more than the 50");
  });
});
