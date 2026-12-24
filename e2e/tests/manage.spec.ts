// The manager view (ui/src/manage.tsx): outstanding work, who holds what, and the task list.
import { expect, test } from "@playwright/test";
import { LIST_LIMITS } from "@todospace/spec";
import { agent, newOrg, panel, said, signIn } from "./helpers.ts";

test("shows open work by view and state, who holds what, and the tasks, filtered", async ({ page }) => {
  const org = await newOrg(["bot", "mia"]);
  const ana = agent("ana");
  await ana.call("report_needed", {
    organization: org.id,
    tasks: [
      { key: "a", title: "Ready one", queue: "docs" },
      { title: "Blocked one", after: ["a"], est: { p50: 2, p90: 5 } },
      { title: "Held one", importance: 5 },
    ],
  });
  const asked = await agent("bot").call("ask_for_work", { organization: org.id });
  expect(asked.outcome).toBe("task");

  await signIn(page, "mia", org, "/manage");
  const outstanding = panel(page, "Outstanding");
  await expect(outstanding.locator("dl.counts").first()).toContainText("ready1");
  await expect(outstanding.locator("dl.counts").first()).toContainText("blocked1");
  await expect(panel(page, "Who holds what").getByRole("row", { name: /local:bot Held one/ })).toBeVisible();
  await expect(panel(page, "Queues").getByRole("row", { name: "docs 1 1" })).toBeVisible();

  await expect(outstanding).toContainText("Work in them: 2 to 5 h, 1 without an estimate.");
  await expect(panel(page, "What holds up the most").getByRole("row", { name: "Ready one open 1 2 to 5 h" })).toBeVisible();

  const tasks = panel(page, "Tasks");
  await expect(tasks.getByRole("row")).toHaveCount(4);
  await tasks.getByLabel("View").selectOption("blocked");
  await tasks.getByRole("button", { name: "Show" }).click();
  await expect(tasks.getByRole("row")).toHaveCount(2);
  await expect(tasks.getByRole("row").nth(1)).toContainText("Blocked one");
});

test("is about the work asked for, with what holds it up in the organization and outside", async ({ page }) => {
  const org = await newOrg(["bot", "mia"]);
  await agent("ana").call("report_needed", {
    organization: org.id,
    tasks: [
      { key: "a", title: "Write", queue: "docs", tags: ["spring"] },
      { title: "Print", queue: "docs", after: ["a"], est: { p50: 2, p90: 2 } },
      { title: "Paint", queue: "house", after_external: [{ source: "weather", id: "dry" }], est: { p50: 9, p90: 9 } },
    ],
  });
  await signIn(page, "mia", org, "/manage");
  const which = panel(page, "Which work");
  const blockers = panel(page, "What holds up the most").getByRole("row");
  await expect(which).toContainText("Outstanding work, the forecast and flow are of all tasks.");
  await expect(blockers).toHaveText([/^What/, "weather dryoutside the organization19 to 9 h", "Writeopen12 to 2 h"]);

  await which.getByLabel("Queue").fill("docs");
  await which.getByRole("button", { name: "Show" }).click();
  await expect(which).toContainText("only of tasks in the queue docs.");
  await expect(blockers).toHaveCount(2);
  await expect(panel(page, "Queues").getByRole("row")).toHaveCount(2);
  await panel(page, "Flow").getByRole("img").focus();
  await expect(panel(page, "Flow").locator(".readout")).toContainText("2 unfinished");

  // One refused leaves the page as it was.
  await which.getByLabel("Task, with its parts").fill("tsk_none");
  await which.getByRole("button", { name: "Show" }).click();
  await expect(said(page)).toContainText("no task tsk_none");
  await expect(which).toContainText("only of tasks in the queue docs.");

  await which.getByLabel("Task, with its parts").fill("");
  await which.getByLabel("Queue").fill("");
  await which.getByLabel("Held by").fill("local:bot");
  await which.getByRole("button", { name: "Show" }).click();
  await expect(which).toContainText("only of tasks held by local:bot. The forecast and flow are whoever holds them.");
  await expect(panel(page, "Queues")).toContainText("No open work.");
  await panel(page, "Flow").getByRole("img").focus();
  await expect(panel(page, "Flow").locator(".readout")).toContainText("3 unfinished");
});

test("says when work will be done, what drives that, and what is left out", async ({ page }) => {
  const org = await newOrg(["bot", "mia"]);
  const { created } = await agent("ana").call("report_needed", {
    organization: org.id,
    tasks: [
      { key: "a", title: "Write", queue: "docs", est: { p50: 2, p90: 2 } },
      { title: "Print", queue: "docs", after: ["a"], est: { p50: 100, p90: 100 } },
      { title: "Train", queue: "lab", needs: ["gpu"] },
    ],
  });
  await agent("bot").call("ask_for_work", { organization: org.id, queues: ["none"] });
  await signIn(page, "mia", org, "/manage");
  const when = panel(page, "When it will be done");
  await when.getByRole("button", { name: "Forecast" }).click();
  await expect(when).toContainText("Very likely before");
  await expect(when).toContainText("1 task left out: no worker about offers gpu.");
  await expect(when.getByRole("row")).toHaveText([/^Task/, "Writeopen100%no time2 h", "Printopen100%no time4 d"]);

  // Of other work, it is asked for anew.
  await panel(page, "Which work").getByLabel("Queue").fill("lab");
  await panel(page, "Which work").getByRole("button", { name: "Show" }).click();
  await expect(when.getByRole("row")).toHaveCount(0);
  await when.getByRole("button", { name: "Forecast" }).click();
  await expect(when).toContainText("Nobody can say when.");

  // And on a task's own page.
  await page.goto(`/manage?task=${created[0]?.id ?? ""}`);
  await when.getByRole("button", { name: "Forecast" }).click();
  await expect(when.getByRole("row")).toHaveCount(2);
});

test("shows more of the tasks it listed, whatever the filter says since", async ({ page }) => {
  const org = await newOrg(["mia"]);
  const many = LIST_LIMITS.default + 1;
  await agent("ana").call("report_needed", { organization: org.id, tasks: Array.from({ length: many }, (_, i) => ({ title: `Task ${String(i)}`, queue: i === 0 ? "docs" : "build" })) });

  await signIn(page, "mia", org, "/manage");
  const tasks = panel(page, "Tasks");
  await expect(tasks.getByRole("row")).toHaveCount(1 + LIST_LIMITS.default);
  // Chosen, but not shown: More goes on with the list there is.
  await tasks.getByLabel("Queue").fill("build");
  await tasks.getByRole("button", { name: "More" }).click();
  await expect(tasks.getByRole("row")).toHaveCount(1 + many);
  await expect(tasks.getByRole("row").last()).toContainText("Task 0");
});

test("shows what was asked for last, though an earlier list comes after it", async ({ page }) => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Dig" }, { title: "Paint" }] });
  // The first list is held until the search has been shown.
  let release = (): void => undefined;
  const searched = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/tasks\?/, async (route) => {
    await searched;
    await route.continue();
  });
  // Asked for once the page has been drawn, which can be after the form can be typed in.
  const listed = page.waitForRequest(/\/tasks\?/);
  await signIn(page, "ana", org, "/manage");
  await listed;
  const tasks = panel(page, "Tasks");
  await tasks.getByLabel("Words").fill("paint");
  await tasks.getByRole("button", { name: "Show" }).click();
  await expect(tasks.getByRole("link")).toHaveText(["Paint"]);
  const late = page.waitForResponse(/\/tasks\?/);
  release();
  await (await late).finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(tasks.getByRole("link")).toHaveText(["Paint"]);
});

test("shows managers what is wrong, to be marked as seen or muted", async ({ page }) => {
  const org = await newOrg([]);
  // The system looks some minutes after a change, so what it would find is given here.
  const alert = { id: "alr_1", detector: "growth", severity: "warning", subject: null, explanation: "150 open tasks, up from 80", state: "open", first_seen: new Date().toISOString(), last_seen: new Date().toISOString(), times: 1, muted_until: null as string | null };
  const [late] = (await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Ship" }] })).created;
  const other = { ...alert, id: "alr_2", detector: "late", subject: late?.id ?? "", explanation: "“Ship” is late", state: "acked" };
  await page.route(`**/v1/organizations/${org.id}/alerts`, (route) => route.fulfill({ json: { alerts: [alert, other], next: null } }));
  await page.route("**/alerts/alr_1/*", async (route) => {
    const muted = route.request().url().endsWith("/mute");
    Object.assign(alert, muted ? { state: "muted", muted_until: new Date(Date.now() + 86_400_000).toISOString() } : { state: "acked", muted_until: null });
    await route.fulfill({ json: alert });
  });
  await signIn(page, "ana", org, "/manage");
  const alerts = panel(page, "Alerts");
  await expect(alerts).toContainText("150 open tasks, up from 80");
  await alerts.getByRole("button", { name: "Mute for a day" }).first().click();
  await expect(alerts).toContainText("muted, open again");
  await alerts.getByRole("button", { name: "Seen" }).click();
  await expect(said(page)).toHaveText("Marked as seen.");
  await expect(alerts.getByRole("button", { name: "Seen" })).toHaveCount(0);
  // One about a task leads to it.
  await alerts.getByRole("link", { name: "Open it" }).click();
  await expect(page.getByRole("heading", { name: "Ship" })).toBeVisible();
});

test("shows how work comes in and goes out, as a chart and day by day", async ({ page }) => {
  const org = await newOrg(["bot", "mia"]);
  const bot = agent("bot");
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "One" }, { title: "Two" }, { title: "Three" }] });
  for (const finish of [true, false]) {
    const asked = await bot.call("ask_for_work", { organization: org.id });
    if (asked.outcome !== "task") throw new Error("expected a task");
    if (finish) await bot.call("report_done", { organization: org.id, lease: asked.lease.id, fence: asked.lease.fence, outcome: "done" });
  }
  await signIn(page, "mia", org, "/manage");
  const flow = panel(page, "Flow");
  await expect(flow).toContainText("Done by workers, by needs");
  await flow.getByRole("img").focus();
  await expect(flow.locator(".readout")).toContainText("3 to do so far, 1 done or cancelled so far, 2 unfinished, 1 in progress");
  await page.keyboard.press("ArrowLeft");
  await expect(flow.locator(".readout")).toContainText("0 unfinished");
  await flow.getByRole("img").blur();
  await expect(flow.locator(".readout")).toContainText("Point at a day");
  await flow.getByRole("img").hover();
  await expect(flow.locator(".readout")).toContainText("to do so far, 0 done or cancelled so far");
  await flow.getByText("Day by day").click();
  await expect(flow.getByRole("row").nth(1)).toHaveText(/3010\s*21$/);
  await flow.getByLabel("Over").selectOption("7");
  await expect(flow.getByRole("row")).toHaveCount(8);
});

test("shows what each day came to, made by an owner when no job has", async ({ page }) => {
  const org = await newOrg(["mia"], ["manager"]);
  const ana = agent("ana");
  const { created } = await ana.call("report_needed", { organization: org.id, tasks: [{ key: "a", title: "Dig" }, { title: "Plant", after: ["a"] }, { title: "Rake", importance: 5 }] });
  await ana.call("finish_task", { organization: org.id, task: created[2]?.id ?? "" });
  await signIn(page, "ana", org, "/manage");
  const digest = panel(page, "Digest");
  await digest.getByRole("button", { name: "Make a digest" }).click();
  await expect(digest.locator("dl.counts")).toContainText("tasks reported3");
  await expect(digest).toContainText("1 ready, 1 blocked");
  await expect(digest.getByRole("listitem").filter({ hasText: "Rake" })).toBeVisible();
  await expect(digest.getByRole("button")).toHaveCount(0);
  await digest.getByRole("link", { name: "Dig" }).click();
  await expect(page.getByRole("heading", { name: "Dig" })).toBeVisible();
});

test("tells a manager when there is no digest, with no way to make one", async ({ page }) => {
  const org = await newOrg(["mia"], ["manager"]);
  await signIn(page, "mia", org, "/manage");
  await expect(panel(page, "Digest")).toContainText("None yet.");
  await expect(panel(page, "Digest").getByRole("button")).toHaveCount(0);
});
