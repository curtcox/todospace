// What a sync decides (cli/src/merge.ts), for each way the two sides can have changed.
import { describe, expect, it } from "vitest";
import { mergeSeveral, mergeSingle, mergeStatus, type Status } from "../src/merge.ts";

describe("what there is one of", () => {
  const base = { file: "a", there: "a" };
  it.each([
    ["neither changed", { file: "a", there: "a" }, base, "agreed"],
    ["the file's", { file: "b", there: "a" }, base, "file"],
    ["todospace's", { file: "a", there: "b" }, base, "todospace"],
    ["both, alike", { file: "b", there: "b" }, base, "agreed"],
    ["both, apart", { file: "b", there: "c" }, base, "conflict"],
    ["apart from the start, and still", { file: "a", there: "A" }, { file: "a", there: "A" }, "agreed"],
    ["nothing agreed yet", { file: "a", there: "b" }, undefined, "conflict"],
  ] as const)("%s", (_name, now, was, verdict) => {
    expect(mergeSingle<string>(now, was)).toBe(verdict);
  });
  it("takes the word it is told to only where they conflict", () => {
    expect(mergeSingle({ file: "b", there: "c" }, base, "todospace")).toBe("todospace");
    expect(mergeSingle({ file: "b", there: "a" }, base, "todospace")).toBe("file");
  });
});

describe("what there are several of", () => {
  it("copies each addition and removal over, and leaves what differed before", () => {
    const base = { file: ["a", "b"], there: ["a", "b", "extra"] };
    expect(mergeSeveral({ file: ["b", "c"], there: ["a", "b", "d", "extra"] }, base)).toEqual({ todospace: { add: ["c"], remove: ["a"] }, file: { add: ["d"], remove: [] } });
    expect(mergeSeveral({ file: ["x"], there: ["y"] }, undefined)).toEqual({ todospace: { add: [], remove: [] }, file: { add: [], remove: [] } });
  });
});

describe("how far a task has got", () => {
  const was = (file: Status, there: Status = file) => ({ file, there });
  it.each([
    ["done in the file", was("done", "open"), was("open"), "file"],
    ["done there", was("open", "done"), was("open"), "todospace"],
    ["done in the file while a worker has it", was("done", "active"), was("open"), "file"],
    ["done there, and in progress here", was("active", "done"), was("open"), "todospace"],
    ["taken by a worker", was("open", "active"), was("open"), "todospace"],
    ["given back", was("active", "open"), was("active"), "todospace"],
    ["marked in progress by hand", was("active", "open"), was("open"), "agreed"],
    ["opened again in the file", was("open", "done"), was("done"), "file"],
    ["opened again there", was("done", "open"), was("done"), "todospace"],
    ["done in one, cancelled in the other", was("done", "cancelled"), was("open"), "conflict"],
    ["done there, on first sight", was("open", "done"), undefined, "todospace"],
  ] as const)("%s", (_name, now, base, verdict) => {
    expect(mergeStatus(now, base)).toBe(verdict);
  });
});
