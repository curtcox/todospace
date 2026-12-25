// Changes to one task of a Tasklines file (cli/src/edit.ts), and that nothing else in it moves.
import { describe, expect, it } from "vitest";
import { CannotWrite, addTask, changeAfter, changeNeeds, changeTags, nameTask, setField, setNotes, setStatus, setTitle } from "../src/edit.ts";
import { sayTitle, type Terms } from "../src/terms.ts";
import { readTasklines } from "../src/tasklines.ts";

const FILE = `# Shop

- @ana can:ts

Some words about it.

- [ ] Build it ^build needs:ts,"big truck" after:plan+2d #web #shop !high
  First line
  - a point
  - [ ] A part ^part due:2027-01-05
    Its note
- [x] Plan it ^plan done:2026-12-01
- [ ] No name yet est:3h
`;
const lines = (after: string) => {
  const [a, b] = [FILE.split("\n"), after.split("\n")];
  return { gone: a.filter((l) => !b.includes(l)), came: b.filter((l) => !a.includes(l)) };
};

describe("one task's line", () => {
  it.each([
    ["its status", setStatus(FILE, "^part", "done", "2026-12-25"), "  - [x] A part ^part due:2027-01-05 done:2026-12-25"],
    ["a done one opened", setStatus(FILE, "^plan", "open", null), "- [ ] Plan it ^plan"],
    ["its title, with what would read as fields", setTitle(FILE, "^plan", "See #12 and due:soon"), `- [x] ${sayTitle("See #12 and due:soon")} ^plan done:2026-12-01`],
    ["a new date", setField(FILE, "^plan", "start", "2026-11-01"), "- [x] Plan it ^plan done:2026-12-01 start:2026-11-01"],
    ["another date", setField(FILE, "^part", "due", "2027-02-01"), "  - [ ] A part ^part due:2027-02-01"],
    ["no date", setField(FILE, "^part", "due", null), "  - [ ] A part ^part"],
    ["priority", setField(FILE, "^build", "priority", "low"), '- [ ] Build it ^build needs:ts,"big truck" after:plan+2d #web #shop !low'],
    ["tags", changeTags(FILE, "^build", ["new"], ["web"]), '- [ ] Build it ^build needs:ts,"big truck" after:plan+2d #shop !high #new'],
    ["needs", changeNeeds(FILE, "^build", ["a b"], ["ts"]), '- [ ] Build it ^build needs:"big truck","a b" after:plan+2d #web #shop !high'],
    ["what it waits for, its lag kept", changeAfter(setStatus(FILE, "^plan", "done", "2026-12-01"), "^part", ["^plan"], []), "  - [ ] A part ^part due:2027-01-05 after:plan"],
    ["a name", nameTask(FILE, "> No name yet", "later"), "- [ ] No name yet est:3h ^later"],
  ])("%s", (_name, after, line) => {
    expect(lines(after)).toMatchObject({ came: [line] });
    expect(lines(after).gone).toHaveLength(1);
  });

  it("refuses what it can't write, or what would touch another task", () => {
    expect(() => changeAfter(FILE, "^build", ["> No name yet"], [])).toThrow(CannotWrite);
    expect(() => changeAfter(FILE, "^plan", ["^build"], [])).toThrow(CannotWrite);
    expect(() => setTitle(FILE, "^none", "x")).toThrow("not in the file");
  });
});

describe("the text under a task", () => {
  it("is replaced, its parts left; and is added to", () => {
    expect(lines(setNotes(FILE, "^build", "Other words\n- [ ] not a part\n# nor a heading"))).toEqual({ gone: ["  First line", "  - a point"], came: ["  Other words", "  • - [ ] not a part", "  • # nor a heading"] });
    expect(lines(setNotes(FILE, "^part", "Done: well", { add: true }))).toEqual({ gone: [], came: ["    Done: well"] });
    expect(lines(setNotes(FILE, "^build", ""))).toEqual({ gone: ["  First line", "  - a point"], came: [] });
  });
  it("is not replaced when it has code, which todospace never saw", () => {
    const code = FILE.replace("  First line", "  First line\n  ```\n  x = 1\n  ```");
    expect(() => setNotes(code, "^build", "Other")).toThrow("more than todospace can show");
  });
  it("keeps a file's line ends", () => {
    const after = setNotes(FILE.replaceAll("\n", "\r\n"), "^part", "New");
    expect(after.replaceAll("\r\n", "")).not.toContain("\n");
  });
});

describe("a new task", () => {
  const terms: Terms = { title: "Ship !high", body: "One\n\nTwo", priority: "low", due: "2027-03-01", start: null, every: "2w", est: 1.5, needs: ["ts"], tags: ["web"], after: [] };
  it("goes under another, or last, or into an empty file", () => {
    for (const [src, parent] of [[FILE, "^build"], [FILE, null], ["", null]] as const) {
      const { tasks } = readTasklines(addTask(src, "tsk_1", terms, src === "" ? [] : ["plan"], parent), "2026-12-25");
      expect(tasks.find((t) => t.key === "tsk_1")).toMatchObject({ title: "Ship !high", notes: "One\nTwo", priority: "low", due: "2027-03-01", recurrence: "2w", estimate: 1.5, needs: ["ts"], tags: ["web"], parent: parent === null ? null : tasks.find((t) => t.key === "build")?.id });
    }
  });
});
