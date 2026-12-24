import { describe, expect, it } from "vitest";
import { TodospaceError } from "@todospace/spec";
import { doneThenLoaded, effortText, errorText, num, pagesOf, present, relative, typedOver } from "../src/forms.ts";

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

  it("says what tasks take together, and how many have no estimate", () => {
    expect(effortText({ p50_h: 2, p90_h: 5.5, unestimated: 0 })).toBe("2 to 5.5 h");
    expect(effortText({ p50_h: 2, p90_h: 5, unestimated: 3 })).toBe("2 to 5 h, 3 without an estimate");
    expect(effortText({ p50_h: 0, p90_h: 0, unestimated: 0 })).toBe("");
  });

  it("says times relative to now", () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    expect(relative("2026-12-21T12:00:20Z", now)).toBe("just now");
    expect(relative("2026-12-21T12:05:00Z", now)).toBe("in 5 min");
    expect(relative("2026-12-21T10:00:00Z", now)).toBe("2 h ago");
  });

  it("loads again after a change, made or refused, and says what came of both", async () => {
    const fail = (text: string) => () => Promise.reject(new Error(text));
    let loads = 0;
    const load = () => Promise.resolve(void loads++);
    expect(await doneThenLoaded(() => Promise.resolve("Saved."), load)).toBe("Saved.");
    expect(await doneThenLoaded(fail("refused"), load)).toBe("refused");
    expect(loads).toBe(2);
    expect(await doneThenLoaded(() => Promise.resolve("Saved."), fail("offline"))).toBe("Saved. offline");
    expect(await doneThenLoaded(fail("offline"), fail("offline"))).toBe("offline");
  });

  it("asks for each page from where the last one ended", async () => {
    const first = await pagesOf((from: number = 0) => Promise.resolve({ items: [from, from + 1], next: from < 2 ? from + 2 : null }))();
    expect(first.items).toEqual([0, 1]);
    expect(await first.more?.()).toEqual({ items: [2, 3], more: null });
  });

  it("keeps what was typed only where it differs from what is there", () => {
    expect(typedOver({ a: "1", b: "2" }, { a: "1", b: "" })).toEqual({ b: "" });
  });
});
