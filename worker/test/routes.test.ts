// The static assets answer first except on the paths in wrangler.jsonc's run_worker_first, so a
// route the Worker serves but that list misses would never be reached in a deployment. A pattern
// that begins with ! leaves out what it matches, whatever the others say.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app } from "../src/index.ts";

const patterns = (env as unknown as { TEST_RUN_WORKER_FIRST: string[] }).TEST_RUN_WORKER_FIRST;
const matches = (p: string, path: string) => (p.endsWith("/*") ? path === p.slice(0, -2) || path.startsWith(p.slice(0, -1)) : path === p);
const reaches = (path: string) => patterns.some((p) => !p.startsWith("!") && matches(p, path)) && !patterns.some((p) => p.startsWith("!") && matches(p.slice(1), path));

describe("run_worker_first", () => {
  it("covers every route the Worker registers", () => {
    const paths = [...new Set(app.routes.map((r) => r.path))].filter((p) => p !== "*" && p !== "/*");
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p) => !reaches(p))).toEqual([]);
  });

  it("covers the website's pages, but not its scripts and styles", () => {
    expect(["/", "/index.html", "/o/org_1", "/settings"].filter((p) => !reaches(p))).toEqual([]);
    expect(reaches("/assets/index.js")).toBe(false);
  });
});
