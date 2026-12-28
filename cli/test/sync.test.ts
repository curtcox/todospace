// `todospace sync` when a call fails part way, against a stand-in server; e2e/tests/sync.spec.ts has the rest.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { TaskDetail } from "@todospace/spec";
import { main } from "../src/cli.ts";

const AT = "2026-12-24T10:00:00.000Z";
const task = (n: number, more: Partial<TaskDetail> = {}): TaskDetail => ({
  id: `tsk_0000000000000000000000000${String(n)}`, queue: "default", title: `Task ${String(n)}`, body: "", state: "open", view: "ready", needs: [], importance: 3, tags: [], est: null, value_curve: { kind: "standard" },
  not_before: null, due: null, every: null, next: null, parent: null, related_to: null, origin: null, external: { source: "x", id: `^t${String(n)}` }, attempts: 0, notes: 0, reported_by: "ana", by_outsider: false, created_at: AT, unmet: 0, after: [], asks: null, ...more,
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todospace-sync-"));
  writeFileSync(join(dir, "TASKS.md"), "- [ ] Task 1 ^t1\n- [ ] Task 2 ^t2\n");
});
afterEach(() => {
  rmSync(dir, { recursive: true });
});

/** Sync with a server that has these tasks, and refuses the operations whose paths end so. */
async function sync(tasks: TaskDetail[], refuse?: string) {
  const err: string[] = [];
  const fetch = async (url: string | URL | Request) => {
    const { pathname, searchParams } = new URL(String(url));
    if (refuse !== undefined && pathname.endsWith(refuse)) return Response.json({ error: { code: "forbidden", message: "not now" } }, { status: 403 });
    if (pathname.endsWith("/attempts")) return Response.json({ attempts: [], next: null });
    const one = tasks.find((t) => pathname.endsWith(`/tasks/${t.id}`));
    return Response.json(one ?? { tasks: tasks.filter((t) => t.state === searchParams.get("state")), next: null });
  };
  const code = await main(["sync", join(dir, "TASKS.md"), "--source", "x"], { out: () => undefined, err: (l) => err.push(l), env: { TODOSPACE_URL: "https://todospace.test", TODOSPACE_AS: "ana", TODOSPACE_ORG: "org_00000000000000000000000001" }, fetch, run: async () => ({ code: 1, stdout: "" }) });
  return { code, err: err.join("\n"), file: readFileSync(join(dir, "TASKS.md"), "utf8") };
}

it("stopped before a change there reached the file, copies it the next time", async () => {
  expect(await sync([task(1), task(2)])).toMatchObject({ code: 0 });
  const later = [task(1, { state: "done" }), task(2, { title: "Task two" })];
  expect(await sync(later, "/attempts")).toMatchObject({ code: 1, err: expect.stringContaining("stopped: forbidden") });
  const again = await sync(later);
  expect(again).toMatchObject({ code: 0 });
  expect(again.file).toMatch(/^- \[x\] Task 1 \^t1 done:\S+\n- \[ \] Task two \^t2\n$/);
});
