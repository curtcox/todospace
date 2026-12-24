import { describe, expect, it } from "vitest";
import { FAULTS, names } from "../src/probes.ts";

describe("names", () => {
  const fault = { file: "worker/src/a.ts", says: "table-owner" };
  it("wants the file and the fault together", () => {
    expect(names("/x/worker/src/a.ts\n  1:1  error  no  todospace/table-owner\n\n/x/worker/src/b.ts\n  1:1  error", fault, "lint")).toBe(true);
    expect(names("/x/worker/src/a.ts\n  1:1  error  other\n\n/x/worker/src/b.ts\n  1:1  error  todospace/table-owner", fault, "lint")).toBe(false);
    expect(names("worker/src/a.ts: fine\nworker/src/b.ts: table-owner", fault, "check:repo")).toBe(false);
  });
  it("looks in another file where the fault shows there", () => {
    expect(names("worker/src/c.ts: table-owner", { ...fault, of: "src/c.ts" }, "typecheck")).toBe(true);
  });
});

it("each new file is planted once", () => {
  const files = FAULTS.filter((f) => typeof f.plant === "string").map((f) => f.file);
  expect(new Set(files).size).toBe(files.length);
});
