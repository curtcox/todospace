import { describe, expect, it } from "vitest";
import { findDeadRefs, globRef, namesGone, pathRef, pathsNamed, regexRef } from "../src/dead-refs.ts";
import { openTaskAnchors } from "../src/repo.ts";

const repo = (over: Partial<Parameters<typeof findDeadRefs>[1]> = {}) => ({
  files: ["ui/src/app.tsx", "worker/src/http.ts", "tsconfig.base.json"],
  isIgnored: (p: string) => p === "build" || p.startsWith("node_modules") || p.startsWith("worker/public"),
  exists: (p: string) => p === "node_modules" || ["node_modules/pkg/schema.json", "node_modules/.pnpm/node_modules/@vendor"].includes(p),
  openTasks: new Set(["later"]),
  ...over,
});
const planned = { "worker/src/vendor": "later" };

describe("findDeadRefs", () => {
  it("passes references that match a file", () => {
    const refs = [
      globRef("a", "ui/src/**/*.{ts,tsx}"),
      regexRef("b", "^worker/src"),
      pathRef("c", "tsconfig.base.json"),
      pathRef("d", "worker/src/"),
    ];
    expect(findDeadRefs(refs, repo(), planned)).toEqual([]);
  });

  it("reports references that match nothing", () => {
    const refs = [globRef("a", "ui/src/**/*.ts"), regexRef("b", "^web/src"), pathRef("c", "worker/src/gone.ts")];
    expect(findDeadRefs(refs, repo(), planned)).toEqual([
      "a: ui/src/**/*.ts matches no file",
      "b: /^web/src/ matches no file",
      "c: worker/src/gone.ts matches no file",
    ]);
  });

  it("passes build output that is not built yet", () => {
    const refs = [globRef("a", "build/**"), pathRef("b", "worker/public"), globRef("c", "**/node_modules/**")];
    expect(findDeadRefs(refs, repo(), planned)).toEqual([]);
  });

  it("requires installed paths to exist", () => {
    const refs = [pathRef("a", "node_modules/pkg/schema.json"), pathRef("b", "node_modules/pkg/gone.json"), regexRef("c", "node_modules/@vendor/"), regexRef("d", "node_modules/@gone/")];
    expect(findDeadRefs(refs, repo(), planned)).toEqual(["b: node_modules/pkg/gone.json is not installed", "d: /node_modules/@gone// is not installed"]);
  });

  it("passes a planned folder while its task is open, by glob or regex", () => {
    const refs = [globRef("a", "worker/src/vendor/**"), regexRef("b", "^worker/src/vendor/")];
    expect(findDeadRefs(refs, repo(), planned)).toEqual([]);
  });

  it("fails a planned folder once its task closes", () => {
    expect(findDeadRefs([], repo({ openTasks: new Set() }), planned)).toEqual([
      "worker/src/vendor is planned for ^later, which is not an open task in TASKS.md",
    ]);
  });

  it("fails a planned folder that exists", () => {
    const files = [...repo().files, "worker/src/vendor/sdk.ts"];
    expect(findDeadRefs([], repo({ files }), planned)).toEqual([
      "worker/src/vendor exists now: drop it from PLANNED in scripts/src/dead-refs.ts",
    ]);
  });
});

describe("globRef", () => {
  it("takes the fixed folder before the first wildcard", () => {
    expect(globRef("x", "ui/src/**/*.ts").base).toBe("ui/src");
    expect(globRef("x", "**/dist/**").base).toBe("dist");
    expect(globRef("x", "worker/src/env.ts").base).toBe("worker/src/env.ts");
  });
});

describe("openTaskAnchors", () => {
  it("collects anchors of tasks not done or dropped", () => {
    const tasks = ["- [ ] a ^one who:x", "- [/] b ^two", "- [x] c ^three done:2026-01-01", "- [-] d ^four", "  note ^five"].join("\n");
    expect([...openTaskAnchors(tasks)]).toEqual(["one", "two"]);
  });
});

describe("what instructions and comments name", () => {
  it("finds files by their path from the root, not other text with a slash", () => {
    const text = "// see worker/src/http.ts (worker/src/gone.ts), ui/src/ and https://x.test/ui/src/app.ts, or @todospace/spec/vectors/a.json";
    const refs = pathsNamed("a.ts", text, ["worker", "ui", "spec"]);
    expect(refs.map((r) => r.text)).toEqual(["worker/src/http.ts", "worker/src/gone.ts"]);
    expect(findDeadRefs(refs, repo(), planned)).toEqual(["a.ts: worker/src/gone.ts matches no file"]);
  });

  it("finds code names in code marks that no code has", () => {
    const text = "Use `allowsLocalDev` / `isProduction`, `HandlerOf<\"name\">` and `TABLE_OWNERS`; run `pnpm check`. Not isGone.";
    expect(namesGone("AGENTS.md", text, "const allowsLocalDev = 1; type HandlerOf = 2; TABLE_OWNERS")).toEqual(["AGENTS.md: no code has `isProduction`"]);
  });
});
