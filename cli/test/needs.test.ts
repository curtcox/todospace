// What an assignee stands for, against the vectors any implementation must meet (spec/vectors/import-needs.json).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/import-needs.json" with { type: "json" };
import { REPO_ROOT } from "../src/instance.ts";
import { workOutNeeds } from "../src/needs.ts";
import { readTasklines } from "../src/tasklines.ts";

describe("workOutNeeds", () => {
  it.each(vectors.cases)("$name", ({ people, tasks, task, want }) => {
    const got = workOutNeeds(task, people, tasks);
    // The vectors name capabilities; the wording of the reasons is this implementation's.
    const plain = got.sure ? { ...got, added: got.added.map((c) => c.name) } : { ...got, candidates: got.candidates.map((c) => c.name) };
    expect(plain).toEqual(want);
    for (const c of got.sure ? got.added : got.candidates) expect(c.because).not.toBe("");
  });

  it("settles nearly all of this repository's own tasks, and asks about ^sdk-py", () => {
    const { tasks, people } = readTasklines(readFileSync(join(REPO_ROOT, "TASKS.md"), "utf8"), "2027-01-01");
    const results = tasks.map((t) => ({ key: t.key, ...workOutNeeds(t, people, tasks.filter((o) => o !== t)) }));
    const unsure = results.filter((r) => !r.sure);
    expect(unsure.length).toBeLessThan(tasks.length / 10);
    const asked = unsure.find((r) => r.key === "sdk-py");
    expect(asked).toMatchObject({ doubt: "no_needs", needs: [] });
    // Likeliest first, which changes with the tasks in the file: the vectors check the order.
    expect(asked?.candidates.map((c) => c.name).sort()).toEqual(["ci", "docs", "tests", "ts"]);
  });
});
