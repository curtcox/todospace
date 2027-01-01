// What `todospace sync` and `import` leave in the file with --only and --no-notes: nothing of it is in any
// call, its dry runs included.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { InputOf, TaskDetail } from "@todospace/spec";
import { main } from "../src/cli.ts";
import { readPlan } from "../src/plan.ts";

const FILE = `# Shop

- [ ] Open the doors ^open #shared
  Ring SECRET-NOTE first.
- [ ] Sweep the floor #shared
- [ ] SECRET-LOCK is broken ^lock
  SECRET-WHY
- [ ] SECRET-UNNAMED
- [ ] Hand out keys ^keys after:lock #shared
- [ ] Count the keys ^count after:keys #shared
- [x] SECRET-PAST ^past done:2026-12-01
`;
const AT = "2026-12-24T10:00:00.000Z";

let dir: string;
let there: TaskDetail[];
/** All that was sent, as text. */
let said: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todospace-share-"));
  writeFileSync(join(dir, "TASKS.md"), FILE);
  [there, said] = [[], ""];
});
afterEach(() => {
  rmSync(dir, { recursive: true });
});
const file = () => readFileSync(join(dir, "TASKS.md"), "utf8");
const record = () => readFileSync(join(dir, "TASKS.md.sync.json"), "utf8");
const change = (from: string, to: string) => {
  expect(file()).toContain(from);
  writeFileSync(join(dir, "TASKS.md"), file().replace(from, to));
};

type New = InputOf<"report_needed">["tasks"][number];
function made(t: New): TaskDetail {
  const id = `tsk_0000000000000000000000000${String(there.length + 1)}`;
  return {
    id, queue: "default", title: t.title, body: t.body ?? "", state: "open", view: "ready", needs: t.needs ?? [], importance: 3, tags: t.tags ?? [], est: null, value_curve: { kind: "standard" }, not_before: null, due: null,
    every: null, next: null, parent: null, related_to: null, origin: null, external: t.external ?? null, attempts: 0, notes: 0, reported_by: "ana", by_outsider: false, created_at: AT, unmet: 0, after: [], asks: null,
  };
}

/** Run a command with a server that keeps the tasks it is given. */
async function run(command: string, ...args: string[]) {
  const [out, err]: string[][] = [[], []];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(url));
    const body = typeof init?.body === "string" ? init.body : "";
    said += `${String(url)} ${body}\n`;
    if (init?.method === "POST" && pathname.endsWith("/tasks")) {
      const dry = searchParams.has("dry_run") || new Headers(init.headers).has("dry-run");
      const { tasks }: { tasks: New[] } = JSON.parse(body);
      const created = tasks.map((t) => {
        const had = there.find((x) => x.external?.id === t.external?.id);
        const task = had ?? made(t);
        if (!had && !dry) there.push(task);
        return { id: task.id, key: t.key ?? null, existing: had !== undefined, state: task.state, possible_duplicate_of: null };
      });
      return Response.json({ created });
    }
    const one = there.find((t) => pathname.endsWith(`/tasks/${t.id}`));
    return Response.json(one ?? { tasks: there.filter((t) => t.state === searchParams.get("state")), next: null });
  };
  const code = await main([command, join(dir, "TASKS.md"), "--source", "x", ...args], { out: (l) => out?.push(l), err: (l) => err?.push(l), env: { TODOSPACE_URL: "https://todospace.test", TODOSPACE_AS: "ana", TODOSPACE_ORG: "org_00000000000000000000000001" }, fetch, run: async () => ({ code: 1, stdout: "" }) });
  return { code, out: (out ?? []).join("\n"), err: (err ?? []).join("\n") };
}
const sync = (...args: string[]) => run("sync", "--only", "shared", "--no-notes", ...args);

it("sends the tagged tasks alone, without their notes, and is in step", async () => {
  const first = await sync();
  expect(first).toMatchObject({ code: 0, err: expect.stringContaining("^keys: stays in the file with what it waits for: ^lock") });
  expect(first.err).toContain("^count: stays in the file with what it waits for: ^keys");
  expect(there.map((t) => [t.title, t.body])).toEqual([["Open the doors", ""], ["Sweep the floor", ""]]);
  expect(said).not.toMatch(/SECRET|\^lock|\^past|\^keys/);
  // Only what goes over is given an ^id.
  expect(file()).toBe(FILE.replace("Sweep the floor #shared", "Sweep the floor #shared ^sweep-the-floor"));
  expect(record()).not.toMatch(/SECRET|lock|"body"/);
  const before = [file(), record()];
  expect(await sync()).toMatchObject({ code: 0, err: expect.stringContaining("0 changed, 0 left to settle.") });
  expect([file(), record()]).toEqual(before);
});

it("takes notes neither way, and asks about them once they may go", async () => {
  await sync();
  there = there.map((t) => (t.title === "Open the doors" ? { ...t, body: "Written there" } : t));
  change("Ring SECRET-NOTE first.", "Ring SECRET-NOTE twice.");
  expect((await sync()).code).toBe(0);
  expect(file()).toContain("Ring SECRET-NOTE twice.");
  expect(said).not.toContain("SECRET");
  const before = said;
  for (const fewer of [[], ["--only", "shared"], ["--no-notes"], ["--only", "other", "--no-notes"]]) expect(await run("sync", ...fewer)).toMatchObject({ code: 2, err: expect.stringContaining("the last sync had --only shared --no-notes") });
  expect(said).toBe(before);
  writeFileSync(join(dir, "TASKS.md.sync.json"), record().replace(/ "no_notes": true,\n/, ""));
  expect(await run("sync", "--only", "#shared")).toMatchObject({ code: 1, err: expect.stringContaining("its body is changed in both") });
});

it("says when a task there is no longer one that goes, and sends no more of it", async () => {
  await sync();
  change("Open the doors ^open #shared", "SECRET-DOORS ^open");
  expect(await sync()).toMatchObject({ code: 1, err: expect.stringContaining("^open: has no #shared in the file, but tsk_") });
  expect(said).not.toContain("SECRET");
});

it("says when a task there waits for one that stays", async () => {
  await sync();
  change("^open #shared", "^open after:lock #shared");
  const why = "^open: waits for ^lock, which stays in the file";
  expect(await sync()).toMatchObject({ code: 1, err: expect.stringContaining(why) });
  // It is still to settle the next time.
  expect(await sync()).toMatchObject({ code: 1, err: expect.stringContaining(why) });
  // And no more once that is finished.
  change("- [ ] SECRET-LOCK", "- [x] SECRET-LOCK");
  expect((await sync()).code).toBe(0);
  expect(said).not.toContain("lock");
});

it("an import's plan has nothing of the others either", async () => {
  const { code, out } = await run("import", "--only", "shared", "--no-notes", "--dry-run");
  expect(code).toBe(0);
  expect(out).not.toContain("SECRET");
  const plan = readPlan(out);
  expect(plan).toMatchObject({ left_out: [], closed: [], stays: [{ ref: "^keys", waits_for: ["^lock"] }, { ref: "^count", waits_for: ["^keys"] }] });
  expect(plan.send.map((t) => t.ref)).toEqual(["^open", "> Sweep the floor"]);
  expect((await run("import", "--only", "shared", "--no-notes")).code).toBe(0);
  expect(said).not.toMatch(/SECRET|\^past/);
});

it.each([["--only"], ["--only", "two words"], ["--only", "1st"], ["--no-notes=perhaps"]])("refuses %s %s", async (...args) => {
  expect((await run("sync", ...args)).code).not.toBe(0);
  expect(said).toBe("");
});
