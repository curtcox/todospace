// The schema subset's tagged objects: one flat object whose fields depend on its tag.
import { describe, expect, it } from "vitest";
import { s, validate } from "../src/schema.ts";

const shape = s.tagged("kind", { id: s.str(), "note?": s.str() }, { plain: {}, sized: { size: s.int({ minimum: 1 }), "unit?": s.str() }, broken: { why: s.str() } });
const problems = (v: unknown) => validate(shape, v).problems;

describe("tagged objects", () => {
  it("publish every field, the tag as an enum, and one variant per tag", () => {
    expect(Object.keys(shape.properties ?? {}).sort()).toEqual(["id", "kind", "note", "size", "unit", "why"]);
    expect(shape.properties?.kind).toEqual({ type: "string", enum: ["plain", "sized", "broken"] });
    expect(shape.required).toEqual(["id", "kind"]);
    expect(shape.oneOf?.[1]).toEqual({ type: "object", properties: { kind: { const: "sized" }, why: { not: {} } }, required: ["kind", "size"] });
  });

  it("accept each tag with its own fields", () => {
    expect(problems({ id: "a", kind: "plain" })).toEqual([]);
    expect(problems({ id: "a", kind: "sized", size: 2, unit: "kg", note: "n" })).toEqual([]);
    expect(problems({ id: "a", kind: "broken", why: "it is" })).toEqual([]);
  });

  it("refuse another tag's fields, a missing field of the tag's own, and an unknown tag", () => {
    expect(problems({ id: "a", kind: "plain", size: 2 })).toEqual([{ path: "size", message: "is not allowed here" }]);
    expect(problems({ id: "a", kind: "sized" })).toEqual([{ path: "size", message: "is required" }]);
    expect(problems({ id: "a", kind: "other" })).toContainEqual({ path: "kind", message: "must be one of plain, sized, broken" });
    expect(problems({ id: "a", kind: "sized", size: 0 })).toEqual([{ path: "size", message: "must be at least 1" }]);
  });
});

describe("strings", () => {
  it("count characters, not UTF-16 units, and match patterns over characters (found by Schemathesis)", () => {
    const bold = "\u{1D413}\u{1D421}\u{1D41E}"; // three characters, six UTF-16 units
    expect(validate(s.str({ maxLength: 3 }), bold).problems).toEqual([]);
    expect(validate(s.str({ minLength: 4 }), bold).problems).toHaveLength(1);
    expect(validate(s.str({ pattern: "^.{3}$" }), bold).problems).toEqual([]);
  });
});
