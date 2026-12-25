// The todospace CLI (cli/src/bin.ts) as a person or script runs it: an operation command, and
// `todospace work` running real commands against tasks.
import { expect, test } from "@playwright/test";
import { WORK_EXIT } from "@todospace/spec";
import { agent, newOrg, todospace } from "./helpers.ts";

test("lists tasks as JSON with an operation command", async () => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "From the CLI" }] });
  const r = await todospace(org, ["tasks", "--state", "open", "--json"]);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.stdout)).toMatchObject({ tasks: [{ title: "From the CLI" }], next: null });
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
