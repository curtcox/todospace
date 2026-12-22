// The Tasklines reader (cli/src/tasklines.ts), and the parser it uses, which is vendored.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readTasklines, TasklinesError } from "../src/tasklines.ts";

const TODAY = "2027-03-01";
const FILE = `# Garden

- @ana can:carpentry,wiring free:Sat
- @saw The big saw can:ripping

## Build

- [x] Choose the site ^site done:2027-02-20
- [/] Lay the foundation ^base after:site+2d needs:digging who:ana,ben est:6h due:2027-03-14 !high #ground
  Dig first.
  - By hand
  - [ ] Pour the slab est:1d start:2027-03-10
- [-] Paint it
- [ ] Run the cable after:base,nowhere needs:wiring gives:power
`;

describe("readTasklines", () => {
  it("gives typed tasks, people and warnings", () => {
    const { tasks, people, warnings } = readTasklines(FILE, TODAY);
    expect(tasks.map((t) => [t.id, t.key, t.status, t.parent, t.source.line])).toEqual([
      ["t0", "site", "done", null, 8],
      ["t1", "base", "active", null, 9],
      ["t2", null, "open", "t1", 12],
      ["t3", null, "cancelled", null, 13],
      ["t4", null, "open", null, 14],
    ]);
    expect(tasks[1]).toMatchObject({
      title: "Lay the foundation",
      notes: "Dig first.\n• By hand",
      dependsOn: [{ id: "t0", type: "FS", lag: 2 }],
      needs: ["digging"],
      assignees: ["ana", "ben"],
      estimate: 6,
      due: "2027-03-14",
      priority: "high",
      tags: ["ground"],
      children: ["t2"],
    });
    expect(tasks[2]).toMatchObject({ estimate: 8, start: "2027-03-10" });
    expect(tasks[4]).toMatchObject({ dependsOn: [{ id: "t1" }], gives: ["power"] });
    expect(people.map(({ key, title, can }) => ({ key, title, can }))).toEqual([
      { key: "ana", title: "", can: ["carpentry", "wiring"] },
      { key: "saw", title: "The big saw", can: ["ripping"] },
    ]);
    expect(warnings.map((w) => [w.line, w.message])).toEqual([
      [9, "Nobody and nothing provides “digging”."],
      [14, "No task is named “nowhere”."],
    ]);
  });

  it("refuses a file that tasklines check refuses, saying every reason", () => {
    const read = () => readTasklines("- [ ] A ^a after:b\n- [ ] B ^b after:a\n- [ ] C ^a\n", TODAY);
    expect(read).toThrow(TasklinesError);
    expect(read).toThrow(/^line 1: These tasks wait for each other: A → B → A\.\nline 3: The name “a” is already used on line 1\.$/);
  });

  it("reads this repository's own list", () => {
    const { tasks, warnings } = readTasklines(readFileSync(join(import.meta.dirname, "../../TASKS.md"), "utf8"), TODAY);
    expect(tasks.length).toBeGreaterThan(100);
    expect(tasks.find((t) => t.key === "tasklines-read")?.needs).toContain("ts");
    expect(warnings).toEqual([]);
  });
});

describe("the vendored parser", () => {
  const dir = join(import.meta.dirname, "../vendor/todo-v0.1.0");
  it("is the files SHA256SUMS lists, unchanged", () => {
    const listed = readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n").map((l) => l.split("  "));
    for (const [sum, file = ""] of listed) expect(createHash("sha256").update(readFileSync(join(dir, file))).digest("hex"), file).toBe(sum);
    const present = readdirSync(join(dir, "src"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".js")).map((f) => `src/${f}`);
    expect(listed.map(([, f]) => f).sort()).toEqual(["LICENSE", ...present].sort());
  });
});
