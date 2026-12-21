// Ids sort in the order they were made (worker/src/org/ids.ts).
import { describe, expect, it } from "vitest";
import { newId } from "../src/org/ids.ts";

describe("ids", () => {
  it("are a prefix and 26 Crockford base-32 digits", () => {
    expect(newId("task", Date.now())).toMatch(/^tsk_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("sort in the order they were made: within a millisecond, and when the clock steps back", () => {
    const now = Date.now() + 10_000;
    const made = [newId("task", now), newId("task", now), newId("task", now), newId("task", now - 5), newId("task", now + 1)];
    expect([...made].sort()).toEqual(made);
    expect(new Set(made).size).toBe(made.length);
  });
});
