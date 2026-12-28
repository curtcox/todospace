import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DOCS_PATHS, OPERATIONS, OPERATION_BY_NAME, keysOf, s, validate, type Operation } from "@todospace/spec";
import { EXAMPLES } from "../src/docs/examples.ts";
import { curlOf, fieldsOf, placeOf, typeText } from "../src/docs/schema.ts";

const SRC = join(import.meta.dirname, "../src");
const sources = (readdirSync(SRC, { recursive: true, encoding: "utf8" })).filter((f) => f.endsWith(".tsx"));
const read = (f: string) => readFileSync(join(SRC, f), "utf8");
const isDocs = (f: string) => /^docs[./\\]/.test(f);

const operation = (name: string): Operation => {
  const op = OPERATION_BY_NAME.get(name);
  if (!op) throw new Error(name);
  return op;
};

describe("the documentation", () => {
  it("names only what the site's pages show", () => {
    const pages = sources.filter((f) => !isDocs(f)).map(read).join("\n");
    const named = sources.filter(isDocs).flatMap((f) => [...read(f).matchAll(/<Ui>([^<]+)<\/Ui>/g)].map((m) => m[1] ?? ""));
    expect(named.length).toBeGreaterThan(30);
    // As the text of an element, or a word a component is given: not in passing, in a sentence or a comment.
    const shown = (label: string) => [">", '"', "\n", "/> "].some((before) => ["<", '"', "\n"].some((after) => new RegExp(`${before}\\s*${label.replace(/[^\w ]/g, "\\$&")}\\s*${after}`).test(pages)));
    expect([...new Set(named)].filter((label) => !shown(label))).toEqual([]);
  });

  it("links to places there are", () => {
    const ids = new Map(sources.filter(isDocs).map((f) => [f, [...read(f).matchAll(/ id="([^"]+)"/g)].map((m) => m[1])]));
    const of = (page: string) => [...(ids.get(join("docs", `${page}.tsx`)) ?? []), ...(page === "api" ? (ids.get(join("docs", "reference.tsx")) ?? []) : [])];
    const missing = sources.filter(isDocs).flatMap((f) => {
      const text = read(f);
      const across = [...text.matchAll(/to="(\w+)" at="([^"]+)"/g)].map((m) => ({ page: m[1] ?? "", at: m[2] }));
      const within = [...text.matchAll(/href="#([^"]+)"/g)].map((m) => ({ page: f.replace(/^docs[/\\]|\.tsx$/g, ""), at: m[1] }));
      return [...across, ...within].filter(({ page, at }) => !of(page).includes(at));
    });
    expect(missing).toEqual([]);
    expect(keysOf(DOCS_PATHS).map((p) => DOCS_PATHS[p]).every((p) => p === "/docs" || p.startsWith("/docs/"))).toBe(true);
  });

  it("shows calls that their operations take", () => {
    for (const { name, input } of Object.values(EXAMPLES)) expect({ name, problems: validate(operation(name).input, input).problems }).toEqual({ name, problems: [] });
  });

  it("writes a call as a command, for a device or for local mode", () => {
    const there = { origin: "https://t.test", local: false };
    expect(curlOf(operation("list_tasks"), { organization: "org_1", view: "ready", limit: 5 }, there)).toBe("dba curl -sS 'https://t.test/v1/organizations/org_1/tasks?view=ready&limit=5'");
    expect(curlOf(operation("report_needed"), { organization: "org_1", tasks: [{ title: "Ana's" }] }, there)).toContain(`"title": "Ana'\\''s"`);
    expect(curlOf(operation("resume_organization"), { organization: "org_1" }, there)).toMatch(/ -X DELETE$/);
    expect(curlOf(operation("start_paying"), { organization: "org_1" }, there)).toMatch(/ -X PUT$/);
    expect(curlOf(operation("list_my_organizations"), {}, { origin: "http://localhost:8787", local: true })).toBe("curl -sS 'http://localhost:8787/v1/organizations' \\\n  -H 'Authorization: LocalDev ana'");
  });
});

describe("an operation's fields", () => {
  it("are listed with those inside them, and what they take", () => {
    const schema = s.obj({
      id: s.str({ maxLength: 9, description: "Which" }),
      "at?": s.nullable(s.time()),
      "kinds?": s.arr(s.enum(["a", "b"])),
      parts: s.arr(s.obj({ n: s.int({ minimum: 1, maximum: 3 }) }), { maxItems: 2 }),
      by: s.nullable(s.obj({ who: s.str() })),
      counts: s.record(s.obj({ of: s.num({ minimum: 0 }) })),
    });
    expect(fieldsOf(schema)).toEqual([
      { name: "id", type: "text, up to 9 characters", required: true, about: "Which" },
      { name: "at", type: "time (RFC 3339), or null", required: false, about: "" },
      { name: "kinds", type: "list, each: a | b", required: false, about: "" },
      { name: "parts", type: "list, up to 2", required: true, about: "" },
      { name: "parts[].n", type: "whole number, 1 to 3", required: true, about: "" },
      { name: "by", type: "object, or null", required: true, about: "" },
      { name: "by.who", type: "text", required: true, about: "" },
      { name: "counts", type: "object, by name", required: true, about: "" },
      { name: "counts.*.of", type: "number, at least 0", required: true, about: "" },
    ]);
    expect(typeText({})).toBe("any JSON");
  });

  it("say where a request carries them", () => {
    expect(["organization", "tasks[].title"].map((f) => placeOf(operation("report_needed"), f))).toEqual(["path", "body"]);
    expect(placeOf(operation("list_tasks"), "view")).toBe("query");
  });

  it("are all there, for every operation", () => {
    for (const op of OPERATIONS as readonly Operation[]) expect(fieldsOf(op.input).length, op.name).toBeGreaterThanOrEqual(Object.keys(op.input.properties ?? {}).length);
  });
});
