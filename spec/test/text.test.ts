import { describe, expect, it } from "vitest";
import { list, parts } from "../src/text.ts";

describe("work as text", () => {
  it("reads comma lists", () => {
    expect(list(" ts, Docs ,, gpu ")).toEqual(["ts", "Docs", "gpu"]);
    expect(list("")).toEqual([]);
  });

  it("reads parts one per line, with optional keys and dependencies by key", () => {
    expect(parts("[a] Write the parser\n\n  Test it after: a \n[c] Ship after: a, b")).toEqual([
      { key: "a", title: "Write the parser" },
      { title: "Test it", after: ["a"] },
      { key: "c", title: "Ship", after: ["a", "b"] },
    ]);
    expect(parts("[a] Sell it !urgent\nTell them !urgent after: a\nTidy up after: a")).toEqual([
      { key: "a", title: "Sell it", keeps_urgency: true },
      { title: "Tell them", keeps_urgency: true, after: ["a"] },
      { title: "Tidy up", after: ["a"] },
    ]);
  });
});
