// The words of a text (worker/src/analysis/words.ts).
import { describe, expect, it } from "vitest";
import { searchQuery, titleKey } from "../src/analysis/words.ts";

describe("words", () => {
  it("makes a query that has none of what FTS5 reads as its own", () => {
    expect(searchQuery('Fix "login" OR title:NEAR(x) -y*')).toBe('"fix"* "login"* "or"* "title"* "near"* "x"* "y"*');
    expect(searchQuery("Ünïcode ﬁle")).toBe('"ünïcode"* "file"*');
    expect(searchQuery(" -*\"() ")).toBeNull();
  });

  it("gives titles with the same words the same key", () => {
    expect(titleKey("Fix the login!")).toBe(titleKey("the  LOGIN: fix"));
    expect(titleKey("Fix the login")).not.toBe(titleKey("Fix the logout"));
    expect([titleKey("🚀"), titleKey(" 🔥 ")]).toEqual(["🚀", "🔥"]);
  });
});
