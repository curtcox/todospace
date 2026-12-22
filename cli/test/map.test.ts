// The first import pass, against the vectors any implementation must meet (spec/vectors/import-map.json).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/import-map.json" with { type: "json" };
import { REPO_ROOT } from "../src/instance.ts";
import { mapTasks, type MappedTask, type Question } from "../src/map.ts";
import { readTasklines } from "../src/tasklines.ts";

const map = (file: string) => mapTasks(readTasklines(file, "2027-01-01"), "example");

/** A question as the vectors give it: capabilities by name, and where a problem is, not its words. */
function plainQuestion(q: Question) {
  if (q.kind === "needs") return { ...q, candidates: q.candidates.map((c) => c.name) };
  return q.kind === "unfit" ? { kind: q.kind, problems: q.problems.map((p) => p.path) } : q;
}
function plain({ line: _line, added, questions, task: { external: _external, ...task }, ...m }: MappedTask) {
  return { ...m, task, added: added.map((a) => a.name), questions: questions.map(plainQuestion) };
}

describe("mapTasks", () => {
  it.each(vectors.cases)("$name", ({ file, want }) => {
    const mapped = map(`${file.join("\n")}\n`);
    expect(mapped.map(plain)).toEqual(want);
    for (const m of mapped) {
      expect(m.task.external).toEqual({ source: "example", id: m.ref });
      expect(m.task.title).toBe(m.task.title.trim());
      expect(file[m.line - 1]).toContain(m.task.title);
    }
  });

  it("gives this repository's tasks references of their own, waiting only for each other", () => {
    const mapped = map(readFileSync(join(REPO_ROOT, "TASKS.md"), "utf8"));
    const refs = new Set(mapped.map((m) => m.ref));
    expect(refs.size).toBe(mapped.length);
    for (const m of mapped) for (const a of m.after) expect(refs, m.ref).toContain(a);
  });
});
