// The Python SDK (sdk/python) against a real server: its worker takes a task apart, does a part and fails one.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { agent, asAna, newOrg } from "./helpers.ts";

test("a Python worker decomposes, does and fails tasks", async () => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Plan" }] });

  const { stdout } = await promisify(execFile)("python3", [join(import.meta.dirname, "python_worker.py")], { env: asAna(org) });
  expect(stdout.trim().split("\n")).toEqual(["True", "True", "False"]);

  const { tasks } = await agent("ana").call("list_tasks", { organization: org.id });
  expect(tasks.map((t) => [t.title, t.state]).sort()).toEqual([["Break", "open"], ["Café", "done"], ["Plan", "decomposed"]]);
  const attemptOf = async (title: string) => {
    const task = tasks.find((t) => t.title === title)?.id ?? "";
    return (await agent("ana").call("list_attempts", { organization: org.id, task })).attempts[0];
  };
  expect(await attemptOf("Café")).toMatchObject({ outcome: "done", notes: "did it — in Python" });
  expect(await attemptOf("Break")).toMatchObject({ outcome: "failed", failure: { class: "other", detail: "it broke" } });
});
