// The todospace CLI (cli/src/bin.ts) as a person or script runs it: an operation command, and
// `todospace work` running real commands against tasks.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { WORK_EXIT, computeCid } from "@todospace/spec";
import { agent, newOrg, todospace } from "./helpers.ts";

test("lists tasks as JSON with an operation command", async () => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "From the CLI" }] });
  const r = await todospace(org, ["tasks", "--state", "open", "--json"]);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.stdout)).toMatchObject({ tasks: [{ title: "From the CLI" }], next: null });
});

test("reports a task, is given it and finishes it, all with plain flags", async () => {
  const org = await newOrg();
  const reported = await todospace(org, ["report", "--title", "Write it", "--needs", "ts,docs", "--json"]);
  expect(reported.code).toBe(0);
  expect(JSON.parse((await todospace(org, ["ask", "--capabilities", "ts", "--json"])).stdout)).toMatchObject({ outcome: "try_again_later", reason: "no_matching_capability" });
  const asked = await todospace(org, ["ask", "--capabilities", "ts,docs", "--json"]);
  expect(JSON.parse(asked.stdout)).toMatchObject({ outcome: "task", task: { title: "Write it" } });
  const id = (await agent("ana").call("list_tasks", { organization: org.id })).tasks[0]?.id ?? "";
  expect((await todospace(org, ["heartbeat", "--task", id])).code).toBe(0);
  const done = await todospace(org, ["done", "--task", id, "--notes", "Checked", "--json"]);
  expect(JSON.parse(done.stdout)).toEqual({ outcome: "done", task: id });
  const again = await todospace(org, ["done", "--task", id]);
  expect(again).toMatchObject({ code: 1, stderr: expect.stringContaining(`you hold no lease on ${id}`) });
});

test("publishes a file by its path", async ({}, info) => {
  const org = await newOrg();
  await agent("ana").call("set_content_store", { organization: org.id, key: "hbk_pretend" });
  const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 13) % 256));
  const path = info.outputPath("shot.png");
  writeFileSync(path, bytes);
  const r = await todospace(org, ["publish-content", "--file", path, "--json"]);
  expect(r).toMatchObject({ code: 0, stderr: "" });
  expect(JSON.parse(r.stdout)).toMatchObject({ ref: `t256:${await computeCid(bytes)}`, bytes: 5000 });
});

test("publishes an export encrypted, and keeps its key in a file", async ({}, info) => {
  const org = await newOrg();
  const keyFile = info.outputPath("garden.key");
  const refused = await todospace(org, ["export", "--publish", keyFile]);
  expect(refused).toMatchObject({ code: 1, stderr: expect.stringContaining("until an owner sets a HashBin key") });
  expect(existsSync(keyFile)).toBe(false);
  await agent("ana").call("set_content_store", { organization: org.id, key: "hbk_pretend" });
  const r = await todospace(org, ["export", "--publish", keyFile]);
  expect(r).toMatchObject({ code: 0, stderr: expect.stringContaining("Published, until") });
  expect(JSON.parse(readFileSync(keyFile, "utf8"))).toMatchObject({ link: r.stdout.trim() });
});

test("checks an export by the audit snapshots published of its events", async ({}, info) => {
  const org = await newOrg();
  await agent("ana").call("set_content_store", { organization: org.id, key: "hbk_pretend", snapshots: true });
  await expect.poll(async () => (await agent("ana").call("get_content_store", { organization: org.id })).store?.last_snapshot ?? null).not.toBeNull();
  const file = info.outputPath("garden.json");
  expect((await todospace(org, ["export", file])).code).toBe(0);
  expect(await todospace(org, ["export", "--check", file])).toMatchObject({ code: 0, stdout: expect.stringContaining("ok: t256:") });
  writeFileSync(file, readFileSync(file, "utf8").replace('"type": "content_store.set"', '"type": "content_store.removed"'));
  expect(await todospace(org, ["export", "--check", file])).toMatchObject({ code: 1, stdout: expect.stringContaining("NOT FOUND: t256:") });
});

test("works a task with a command, and reports what its exit code says", async () => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Build", importance: 5 }, { title: "Plan" }] });

  const built = await todospace(org, ["work", "--once", "--", "sh", "-c", `test "$TODOSPACE_TASK_TITLE" = Build && grep -q '"title":"Build"' && exit ${String(WORK_EXIT.done)}`]);
  expect(built.stderr).toContain(": done");
  expect(built.code).toBe(0);

  const planned = await todospace(org, ["work", "--once", "--", "sh", "-c", `printf '[a] Draft\\nReview after: a\\n'; exit ${String(WORK_EXIT.decomposed)}`]);
  expect(planned.code).toBe(0);
  expect(planned.stderr).toContain(": decomposed into");

  const tasks = await agent("ana").call("list_tasks", { organization: org.id });
  expect(tasks.tasks.map((t) => [t.title, t.state]).sort()).toEqual([["Build", "done"], ["Draft", "open"], ["Plan", "decomposed"], ["Review", "open"]]);

  const nothing = await todospace(org, ["work", "--once", "--queues", "elsewhere", "--wait-s", "0", "--", "true"]);
  expect(nothing.code).toBe(0);
  expect(nothing.stderr).toContain("no task");
});

test("reads what a command prints whole, and gives the task back when the command cannot start", async () => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Plan" }] });

  const missing = await todospace(org, ["work", "--once", "--", "no-such-command"]);
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain("ENOENT");
  expect((await agent("ana").call("get_outstanding", { organization: org.id })).leases).toEqual([]);

  // The é arrives in two pieces.
  const planned = await todospace(org, ["work", "--once", "--", "sh", "-c", `printf 'Caf\\303'; sleep 0.2; printf '\\251\\n'; exit ${String(WORK_EXIT.decomposed)}`]);
  expect(planned.stderr).toContain(": decomposed into");
  const tasks = await agent("ana").call("list_tasks", { organization: org.id });
  expect(tasks.tasks.map((t) => t.title)).toContain("Café");
});
