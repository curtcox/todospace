import { describe, expect, it } from "vitest";
import { TodospaceError } from "@todospace/spec";
import { errorText, num, present, relative } from "../src/forms.ts";

describe("forms", () => {
  it("reads numbers", () => {
    expect([num(""), num("2.5"), num("x")]).toEqual([undefined, 2.5, undefined]);
  });

  it("keeps only fields with a value", () => {
    expect(present({ a: 1, b: undefined, c: "", d: [], e: ["x"], f: 0 })).toEqual({ a: 1, e: ["x"], f: 0 });
  });

  it("explains errors with their problems and code", () => {
    const e = new TodospaceError(422, { error: { code: "validation_failed", message: "bad input", problems: [{ path: "title", message: "is required" }] } });
    expect(errorText(e)).toBe("bad input (title is required) [validation_failed]");
    expect(errorText(new Error("offline"))).toBe("offline");
  });

  it("says times relative to now", () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    expect(relative("2026-12-21T12:00:20Z", now)).toBe("just now");
    expect(relative("2026-12-21T12:05:00Z", now)).toBe("in 5 min");
    expect(relative("2026-12-21T10:00:00Z", now)).toBe("2 h ago");
  });
});
