// The GitHub Actions (actions/) as a job runs them: run.sh with what action.yml and GitHub set,
// signing with a dba CLI on the PATH, here one that calls in local mode as an agent of ana's account would.
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ROOT } from "@todospace/scripts/src/local-worker.ts";
import { LOCALDEV_SCHEME, computeCid } from "@todospace/spec";
import { agent, newOrg, type Org } from "./helpers.ts";

interface Step {
  code: number;
  log: string;
  output: string;
  summary: string;
}

/** Run an action in a job as the named principal, once for each attempt of the run. */
async function step(action: "report" | "done", as: string, org: Org, inputs: Record<string, string>, { event = {}, attempt = 1 }: { event?: unknown; attempt?: number } = {}): Promise<Step> {
  const dir = await mkdtemp(join(tmpdir(), "todospace-job-"));
  const at = (name: string) => join(dir, name);
  await writeFile(at("dba"), `#!/bin/sh\ntest "$1" = headers && echo "authorization: ${LOCALDEV_SCHEME} ${as}"\n`);
  await chmod(at("dba"), 0o755);
  await Promise.all([writeFile(at("output"), ""), writeFile(at("summary"), ""), writeFile(at("event"), JSON.stringify(event))]);
  const env = {
    PATH: `${dir}:${process.env.PATH ?? ""}`,
    GITHUB_SERVER_URL: "https://github.example",
    GITHUB_REPOSITORY: "acme/site",
    GITHUB_WORKFLOW: "ci",
    GITHUB_JOB: "test",
    GITHUB_RUN_ID: "42",
    GITHUB_RUN_ATTEMPT: String(attempt),
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: "0f1e2d",
    GITHUB_EVENT_PATH: at("event"),
    GITHUB_OUTPUT: at("output"),
    GITHUB_STEP_SUMMARY: at("summary"),
    INPUT_URL: process.env.E2E_BASE_URL,
    INPUT_ORGANIZATION: org.id,
    ...inputs,
  };
  const { code, log } = await new Promise<Pick<Step, "code" | "log">>((resolve) => {
    execFile("bash", [join(ROOT, "actions/run.sh"), action], { env }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : 1, log: stdout + stderr });
    });
  });
  return { code, log, output: await readFile(at("output"), "utf8"), summary: await readFile(at("summary"), "utf8") };
}

test("todospace-report adds a task for a failure, then its later runs, and a new task once it is back", async () => {
  const org = await newOrg(["ci"]);
  const ana = agent("ana");
  const inputs = { INPUT_TITLE: "The login test fails", INPUT_ID: "login", INPUT_TAGS: "ci" };

  const dry = await step("report", "ci", org, { ...inputs, INPUT_DRY_RUN: "true" });
  expect(dry).toMatchObject({ code: 0, output: "task=\ncreated=false\n" });
  const first = await step("report", "ci", org, inputs);
  expect(first.log).toBe("");
  const { tasks } = await ana.call("list_tasks", { organization: org.id });
  expect(tasks).toHaveLength(1);
  const id = tasks[0]?.id ?? "";
  expect(first).toMatchObject({ code: 0, output: `task=${id}\ncreated=true\n` });
  expect((await step("report", "ci", org, inputs, { attempt: 2 })).output).toBe(`task=${id}\ncreated=false\n`);
  const { notes } = await ana.call("list_notes", { organization: org.id, task: id });
  expect(notes.map((n) => n.evidence[0]?.ref)).toEqual([2, 1].map((n) => `https://github.example/acme/site/actions/runs/42/attempts/${String(n)}`));

  await ana.call("finish_task", { organization: org.id, task: id });
  const back = await step("report", "ci", org, inputs);
  expect(back.output).toContain("created=true");
  expect(back.output).not.toContain(id);
  // And once that is there, it is the one.
  expect((await step("report", "ci", org, inputs)).output).toBe(back.output.replace("true", "false"));
});

test("todospace-done finishes what a merged pull request closes, and says what it could not", async () => {
  const org = await newOrg(["ci", "bea"]);
  const ana = agent("ana");
  const { created } = await ana.call("report_needed", { organization: org.id, tasks: [{ title: "Fix login" }, { title: "Bea's", queue: "bea" }] });
  const [a = "", b = ""] = created.map((c) => c.id);
  await agent("bea").call("ask_for_work", { organization: org.id, queues: ["bea"] });
  const merged = (body: string) => ({ event: { pull_request: { merged: true, title: "Fix login", body, html_url: "https://github.example/acme/site/pull/7", merge_commit_sha: "abc123" } } });

  // What hashbin-publish puts out for a file of the job's.
  const cid = await computeCid("A report, built by this job. ".repeat(10));
  const one = await step("done", "ci", org, { INPUT_ARTIFACTS: cid }, merged(`Closes-Task: ${a}`));
  expect(one).toMatchObject({ code: 0, output: `finished=${a}\n` });
  const { attempts } = await ana.call("list_attempts", { organization: org.id, task: a });
  expect(attempts).toMatchObject([{ worker: "local:ci", outcome: "done", elsewhere: true, evidence: [{ ref: "https://github.example/acme/site/pull/7" }, { ref: "abc123" }, { kind: "cid", ref: `t256:${cid}` }, { kind: "url", ref: `https://hashbin.org/info/${cid}` }] }]);

  // Run again, with one that another worker holds.
  const both = await step("done", "ci", org, {}, merged(`Closes-Task: ${a}\nCloses-Task: ${b}`));
  expect(both).toMatchObject({ code: 1, output: "finished=\n" });
  expect(both.log).toContain(`::error::${b}: a worker holds ${b}`);
  expect(both.summary).toContain(`\`${a}\` was done already`);
});

test("an action says what is wrong with how it was set up", async () => {
  const org = await newOrg();
  const refused = await step("report", "stranger", org, {});
  expect(refused.code).toBe(1);
  expect(refused.log).toContain("::error::");
  expect((await step("done", "ana", org, { INPUT_URL: "http://tasks.example.com" })).log).toContain("https address");
});
