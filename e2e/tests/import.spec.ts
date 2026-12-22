// `todospace import` on a real checkout, into the real thing: what is left of a task in progress
// comes in, importing again adds nothing, and no worker is given what it can't do.
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ROOT } from "@todospace/scripts/src/local-worker.ts";
import { agent, newOrg } from "./helpers.ts";

const TASKS = `- @ana can:ts,docs
- @ops can:ops

- [/] Build the shop ^shop needs:ts who:ana
- [ ] Open it ^open after:shop who:ops
- [ ] Rotate keys ^keys who:ops !high
`;

test("imports a checkout's unfinished tasks once, with only what remains of one in progress", async () => {
  const dir = mkdtempSync(join(tmpdir(), "todospace-e2e-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=Ana", "-c", "user.email=ana@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
  try {
    writeFileSync(join(dir, "TASKS.md"), TASKS);
    git("init", "--quiet");
    git("remote", "add", "origin", "https://user:secret@git.example.com/team/shop.git");
    git("add", ".");
    git("commit", "--quiet", "-m", "The cart");
    // Stands in for the AI: it answers once it has been asked, with the commit there is.
    const answers = { answers: [{ ref: "^shop", verdict: "remains", done: { notes: "The cart", evidence: [{ kind: "commit", ref: git("rev-parse", "HEAD") }, { kind: "path", ref: "TASKS.md" }] }, tasks: [{ key: "checkout", title: "Build the checkout" }] }] };
    writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));

    const org = await newOrg(["bot", "cat"]);
    const run = (): Promise<{ code: number; stdout: string; stderr: string }> =>
      new Promise((resolve) => {
        const env = { ...process.env, TODOSPACE_URL: process.env.E2E_BASE_URL, TODOSPACE_AS: "ana", TODOSPACE_ORG: org.id };
        const args = ["--experimental-strip-types", "--no-warnings", join(ROOT, "cli/src/bin.ts"), "import", "--", "sh", "-c", "grep -q '\"ref\":\"^shop\"' && cat answers.json"];
        execFile(process.execPath, args, { env, cwd: dir }, (error, stdout, stderr) => {
          resolve({ code: typeof error?.code === "number" ? error.code : error ? 1 : 0, stdout, stderr });
        });
      });

    const first = await run();
    expect(first.stderr).toContain("3 created, 0 already there, 0 left out.");
    expect(first.code).toBe(0);
    const { tasks } = await agent("ana").call("list_tasks", { organization: org.id });
    expect(tasks.map((t) => [t.title, t.needs, t.unmet, t.external]).sort()).toEqual([
      ["Build the checkout", ["ts"], 0, { source: "git.example.com/team/shop TASKS.md", id: "^shop" }],
      ["Open it", ["ops"], 1, { source: "git.example.com/team/shop TASKS.md", id: "^open" }],
      ["Rotate keys", ["ops"], 0, { source: "git.example.com/team/shop TASKS.md", id: "^keys" }],
    ]);

    // Rotating keys matters more, but this worker can't do it.
    const ask = { organization: org.id, status: { capabilities: ["ts"] } };
    expect(await agent("bot").call("ask_for_work", ask)).toMatchObject({ outcome: "task", task: { title: "Build the checkout" } });
    expect(await agent("cat").call("ask_for_work", ask)).toMatchObject({ outcome: "try_again_later" });

    writeFileSync(join(dir, "TASKS.md"), TASKS.replace("[ ] Rotate", "[x] Rotate"));
    const second = await run();
    expect(second.stderr).toContain("0 created, 2 already there, 0 left out.");
    expect(second.stderr).toContain("^keys: finished in");
    expect(second.code).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
