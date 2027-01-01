// `todospace sync` on a real file and server: what changes on either side reaches the other, once, and
// what changes on both is left alone. And the organization's tasks as a Tasklines file.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { agent, newOrg, todospace } from "./helpers.ts";

const TASKS = `# Shop

Words that are no task.

- [ ] Build the shop ^shop needs:ts est:3h !high #web
  With a cart.
- [ ] Open it ^open after:shop due:2027-03-01
- [ ] Sweep the floor
- [ ] Water the plants ^plants every:w start:2026-12-01
- [x] Sign the lease ^lease done:2026-12-01
`;

let dir: string;
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todospace-e2e-"));
  execFileSync("git", ["-C", dir, "init", "--quiet"]);
  writeFileSync(join(dir, "TASKS.md"), TASKS);
});
test.afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});
const file = () => readFileSync(join(dir, "TASKS.md"), "utf8");
const lineOf = (key: string) => file().split("\n").find((l) => l.includes(` ^${key}`));
const change = (from: string, to: string) => {
  expect(file()).toContain(from);
  writeFileSync(join(dir, "TASKS.md"), file().replace(from, to));
};

test("keeps a file and an organization in step", async () => {
  const org = await newOrg(["bot"]);
  const ana = agent("ana");
  const sync = (...args: string[]) => todospace(org, ["sync", "--source", "shop", ...args], dir);
  /** In step: another sync finds nothing to do, and leaves both files as they are. */
  const settled = async () => {
    const before = [file(), readFileSync(join(dir, "TASKS.md.sync.json"), "utf8")];
    expect(await sync()).toEqual({ code: 0, stdout: "", stderr: "0 changed, 0 left to settle.\n" });
    expect([file(), readFileSync(join(dir, "TASKS.md.sync.json"), "utf8")]).toEqual(before);
  };
  const tasks = async () => new Map((await ana.call("list_tasks", { organization: org.id })).tasks.map((t) => [t.title, t]));
  const task = async (title: string) => {
    const found = (await tasks()).get(title);
    if (!found) throw new Error(`no task ${title}`);
    return found;
  };

  const dry = await sync("--dry-run");
  expect(dry.stderr).toContain("Nothing was changed.");
  expect([(await tasks()).size, file()]).toEqual([0, TASKS]);

  // First: all of the file's unfinished tasks go over, and the one with no ^id is given one.
  const first = await sync();
  expect(first.stderr).toContain("0 left to settle");
  expect(first.code).toBe(0);
  expect([...(await tasks()).keys()].sort()).toEqual(["Build the shop", "Open it", "Sweep the floor", "Water the plants"]);
  expect(file()).toBe(TASKS.replace("Sweep the floor", "Sweep the floor ^sweep-the-floor"));
  await settled();

  // Changes on both sides, to different things of the same tasks.
  const shop = await task("Build the shop");
  const open = await task("Open it");
  await ana.call("edit_task", { organization: org.id, task: shop.id, title: "Build the whole shop", est: { p50: 5 }, tags: ["web", "big"] });
  await ana.call("edit_task", { organization: org.id, task: open.id, body: "Ring the bell", value_curve: { kind: "standard" } });
  change("With a cart.", "With two carts.");
  change("needs:ts", "needs:ts,docs");
  change("^open after:shop due:2027-03-01", "^open due:2027-03-01 #party");
  change("- [ ] Sweep", "- [x] Sweep");
  const both = await sync();
  expect(both).toMatchObject({ code: 0, stderr: expect.stringContaining("0 left to settle") });
  expect(lineOf("shop")).toBe("- [ ] Build the whole shop ^shop needs:ts,docs est:5h !high #web #big");
  expect(file()).toContain("- [ ] Open it ^open #party\n  Ring the bell\n");
  expect(await task("Build the whole shop")).toMatchObject({ body: "With two carts.", needs: ["docs", "ts"], tags: ["web", "big"], est: { p50_h: 5 } });
  expect(await task("Open it")).toMatchObject({ after: [], unmet: 0, tags: ["party"], due: null });
  expect((await task("Sweep the floor")).state).toBe("done");
  await settled();

  // The same thing on both sides: neither is taken, until one is said to be.
  await ana.call("edit_task", { organization: org.id, task: open.id, title: "Open the doors" });
  change("Open it", "Open it up");
  const conflict = await sync();
  expect(conflict).toMatchObject({ code: 1, stderr: expect.stringContaining("its title is “Open it up” in the file, and “Open the doors” in todospace") });
  expect((await sync()).code).toBe(1);
  expect((await sync("--prefer", "file")).code).toBe(0);
  expect((await task("Open it up")).id).toBe(open.id);
  await settled();

  // A worker takes a task, splits it, and does a part; the parts come into the file.
  const asked = await agent("bot").call("ask_for_work", { organization: org.id, status: { capabilities: ["ts", "docs"] } });
  if (asked.outcome !== "task" || asked.task.id !== shop.id) throw new Error("expected the shop");
  expect((await sync()).code).toBe(0);
  expect(lineOf("shop")).toContain("- [/] Build the whole shop");
  const { lease } = asked;
  const split = await agent("bot").call("report_done", { organization: org.id, lease: lease.id, fence: lease.fence, outcome: "decomposed", parts: [{ key: "a", title: "Lay bricks" }, { title: "Paint", after: ["a"] }] });
  if (split.outcome !== "decomposed") throw new Error("expected parts");
  const [bricks = "", paint = ""] = split.parts;
  expect((await sync()).code).toBe(0);
  expect(lineOf("shop")).toContain("- [ ] Build the whole shop");
  expect(lineOf(bricks)).toMatch(/^ {2}- \[ \] Lay bricks/);
  expect(lineOf(paint)).toContain(`after:${bricks}`);
  await settled();

  // Done there with what its worker said; and here, with the task it was the last part of.
  await ana.call("finish_task", { organization: org.id, task: bricks, notes: "All laid", evidence: [{ kind: "commit", ref: "abc1234" }] });
  change("- [ ] Paint", "- [x] Paint");
  change("- [ ] Water", "- [x] Water");
  const finished = await sync();
  expect(finished).toMatchObject({ code: 0, stderr: expect.stringContaining("0 left to settle") });
  expect(lineOf(bricks)).toMatch(/- \[x\] Lay bricks .*done:\d{4}-\d\d-\d\d$/);
  expect(file()).toContain("    Done: All laid\n    commit abc1234\n");
  expect((await task("Paint")).state).toBe("done");
  // The next watering takes the last one's place.
  expect(lineOf("plants")).toMatch(/^- \[ \] Water the plants \^plants every:w start:20\d\d-\d\d-\d\d$/);
  expect(lineOf("plants")).not.toContain("start:2026-12-01");
  const last = await sync();
  expect(last.code).toBe(0);
  expect(lineOf("shop")).toMatch(/^- \[x\] Build the whole shop/);
  await settled();

  // Opened again here, dropped here, and with --tag, brought in from there.
  change(lineOf("sweep-the-floor") ?? "", "- [ ] Sweep the floor ^sweep-the-floor");
  change(`${lineOf("open") ?? ""}\n  Ring the bell\n`, "");
  await ana.call("report_needed", { organization: org.id, tasks: [{ title: "Buy a till", tags: ["shop"], body: "A red one" }, { title: "Not for the file" }] });
  const gone = await sync("--tag", "shop");
  expect(gone).toMatchObject({ code: 1, stderr: expect.stringContaining("^open: gone from the file") });
  expect((await task("Sweep the floor")).state).toBe("open");
  expect(file()).toMatch(/- \[ \] Buy a till \^tsk_\S+ #shop\n {2}A red one\n$/);
  expect(file()).not.toContain("Not for the file");
  expect((await task("Open it up")).state).toBe("open");
  await ana.call("cancel_task", { organization: org.id, task: open.id });
  expect((await sync()).code).toBe(0);
  await settled();
  expect(file()).toContain("Words that are no task.");
});

test("leaves what one side can't take, says so, and copies it once it can", async () => {
  const org = await newOrg(["bot"]);
  const ana = agent("ana");
  const sync = (...args: string[]) => todospace(org, ["sync", "--source", "shop", ...args], dir);
  const get = async (title: string) => (await ana.call("list_tasks", { organization: org.id })).tasks.find((t) => t.title === title);
  // In progress, so what is left of it is anyone's guess: it is not reported, nor what waits for it.
  change("- [ ] Open it", "- [/] Fit the door ^door\n- [ ] Open it");
  const first = await sync();
  expect(first).toMatchObject({ code: 1, stderr: expect.stringContaining("^door: not reported") });
  // Something reported already comes to wait for it.
  change("^plants", "^plants after:door");
  expect((await sync()).code).toBe(1);
  expect(await get("Water the plants")).toMatchObject({ after: [] });
  change("- [/] Fit", "- [ ] Fit");
  expect((await sync()).code).toBe(0);
  expect(await get("Water the plants")).toMatchObject({ after: [(await get("Fit the door"))?.id] });

  // While a worker has it, what it needs can't change; its title can.
  const asked = await agent("bot").call("ask_for_work", { organization: org.id, status: { capabilities: ["ts"] } });
  if (asked.outcome !== "task" || asked.task.title !== "Build the shop") throw new Error("expected the shop");
  change("Build the shop ^shop needs:ts", "Build a shop ^shop needs:ts,docs");
  const held = await sync();
  expect(held).toMatchObject({ code: 1, stderr: expect.stringContaining("^shop: todospace did not take it (changed needs)") });
  expect(await get("Build a shop")).toMatchObject({ needs: ["ts"], state: "leased" });
  await agent("bot").call("release", { organization: org.id, lease: asked.lease.id, fence: asked.lease.fence, reason: "Lunch" });
  expect((await sync()).code).toBe(0);
  expect(await get("Build a shop")).toMatchObject({ needs: ["docs", "ts"] });

  // A window is more than a due: says.
  const door = (await get("Fit the door"))?.id ?? "";
  await ana.call("edit_task", { organization: org.id, task: door, value_curve: { kind: "window", from: "2027-01-01T00:00:00Z", until: "2027-02-01T00:00:00Z" } });
  expect((await sync()).code).toBe(0);
  change("^door", "^door due:2027-01-05");
  expect(await sync()).toMatchObject({ code: 1, stderr: expect.stringContaining("^door: its due changed in the file") });
  expect(await get("Fit the door")).toMatchObject({ value_curve: { kind: "window" } });
  expect((await sync("--prefer", "file")).code).toBe(0);
  expect(await get("Fit the door")).toMatchObject({ value_curve: { kind: "deadline", due: "2027-01-06T00:00:00.000Z" } });
  expect(await sync()).toMatchObject({ code: 0, stdout: "" });
});

test("takes up where an import left off, with no record", async () => {
  const org = await newOrg();
  expect((await todospace(org, ["import", "--source", "shop"], dir)).code).toBe(0);
  const first = await todospace(org, ["sync", "--source", "shop"], dir);
  expect(first).toMatchObject({ code: 0, stderr: expect.stringContaining("1 changed, 0 left to settle.") });
  expect(lineOf("sweep-the-floor")).toBeDefined();
  expect((await agent("ana").call("list_tasks", { organization: org.id })).tasks).toHaveLength(4);
});

test("exports an organization's tasks as a Tasklines file", async () => {
  const org = await newOrg(["bot"]);
  expect((await todospace(org, ["import", "--source", "shop"], dir)).code).toBe(0);
  await agent("bot").call("ask_for_work", { organization: org.id, status: { capabilities: ["ts"] } });
  const { code, stdout } = await todospace(org, ["export", "--tasklines"], dir);
  expect(code).toBe(0);
  expect(stdout).toContain("- @local-bot local:bot\n");
  expect(stdout).toMatch(/- \[\/\] Build the shop \^tsk_\S+ needs:ts who:local-bot est:3h !high #web\n {2}With a cart\.\n {2}todospace: \{/);
  expect(stdout).toMatch(/- \[ \] Open it \^tsk_\S+ after:tsk_\S+ due:2027-03-01\n/);
});

test("sends only the tagged tasks, without their notes", async () => {
  const org = await newOrg([]);
  const sync = (...args: string[]) => todospace(org, ["sync", "--source", "shop", ...args], dir);
  const only = ["--only", "web", "--no-notes"];
  expect((await sync(...only)).code).toBe(0);
  const { tasks } = await agent("ana").call("list_tasks", { organization: org.id });
  expect(tasks.map((t) => [t.title, t.body])).toEqual([["Build the shop", ""]]);
  expect(file()).toBe(TASKS);
  expect(await sync(...only)).toEqual({ code: 0, stdout: "", stderr: "0 changed, 0 left to settle.\n" });
  expect((await sync()).code).toBe(2);
});
