// The static assets answer first except on the paths in wrangler.jsonc's run_worker_first, so a
// route the Worker serves but that list misses would never be reached in a deployment.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app } from "../src/index.ts";

const patterns = (env as unknown as { TEST_RUN_WORKER_FIRST: string[] }).TEST_RUN_WORKER_FIRST;
const reaches = (path: string) => patterns.some((p) => (p.endsWith("/*") ? path === p.slice(0, -2) || path.startsWith(p.slice(0, -1)) : path === p));

describe("run_worker_first", () => {
  it("covers every route the Worker registers", () => {
    const paths = [...new Set(app.routes.map((r) => r.path))].filter((p) => p !== "*" && p !== "/*");
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p) => !reaches(p))).toEqual([]);
  });
});
