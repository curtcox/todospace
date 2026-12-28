import { describe, expect, it } from "vitest";
import { computeCid } from "../src/cid.ts";
import { links, list, parts } from "../src/text.ts";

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
    expect(parts("[a] Which? !urgent !asks: this |that after: b\nWhy? !asks\nSay what it !asks for")).toEqual([
      { key: "a", title: "Which?", keeps_urgency: true, asks: { choices: ["this", "that"] }, after: ["b"] },
      { title: "Why?", asks: {} },
      { title: "Say what it !asks for" },
    ]);
  });

  it("reads links one per line, and what each is", async () => {
    const cid = await computeCid("x");
    expect(links(`https://example.com/1\n\n ${cid}\nt256:${cid}.txt\nt256:cut\n${"a1".repeat(20)}`).map((l) => l.kind)).toEqual(["url", "cid", "cid", "cid", "commit"]);
  });
});
