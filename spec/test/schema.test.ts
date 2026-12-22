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

describe("objects", () => {
  it("have only the fields their schema names, not those every object answers to", () => {
    const limited = s.obj({ roles: s.str(), "hours?": s.int({ maximum: 10 }) });
    for (const name of ["constructor", "toString", "__proto__"]) {
      const v: unknown = JSON.parse(`{"roles":"a","${name}":{"hours":99}}`);
      expect(validate(limited, v).problems).toEqual([{ path: name, message: "is not a known field" }]);
    }
    expect(validate(limited, Object.create({ roles: "a" })).problems).toEqual([{ path: "roles", message: "is required" }]);
    const open = validate(s.record(s.json()), JSON.parse('{"__proto__":{"hours":99}}')).value;
    expect([Object.keys(open), open.hours]).toEqual([["__proto__"], undefined]);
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

describe("times", () => {
  it("are moments that exist, with a zone", () => {
    const refused = (v: string) => validate(s.time(), v).problems.length > 0;
    for (const ok of ["2026-12-21T09:00:00Z", "2028-02-29T23:59:59.5+05:30"]) expect(refused(ok), ok).toBe(false);
    for (const bad of ["2026-99-99T99:99:99Z", "2026-02-30T00:00:00Z", "2027-02-29T00:00:00Z", "2026-12-21T09:00:00+99:00", "2026-12-21T09:00:00", "2026-12-21"]) expect(refused(bad), bad).toBe(true);
  });
});

describe("literals, nullable values and keyed objects", () => {
  it("accept exactly what they declare", () => {
    expect(validate(s.lit(true), true).problems).toEqual([]);
    expect(validate(s.lit(true), false).problems).toEqual([{ path: "(input)", message: "must be true" }]);
    expect(s.lit(3)).toEqual({ type: "integer", const: 3 });
    const maybe = s.nullable(s.int({ minimum: 1 }));
    expect(validate(maybe, null).problems).toEqual([]);
    expect(validate(maybe, 2).problems).toEqual([]);
    expect(validate(maybe, 0).problems).toEqual([{ path: "(input)", message: "must be at least 1" }]);
    const counts = s.keyed(["a", "b"] as const, s.int());
    expect(validate(counts, { a: 1, b: 2 }).problems).toEqual([]);
    expect(validate(counts, { a: 1 }).problems).toEqual([{ path: "b", message: "is required" }]);
    expect(validate(counts, { a: 1, b: 2, c: 3 }).problems).toEqual([{ path: "c", message: "is not a known field" }]);
  });
});
