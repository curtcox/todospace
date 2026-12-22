// The worker console (ui/src/work.tsx): report work, ask for it, and report what happened.
import { expect, test } from "@playwright/test";
import { agent, askForWork, newOrg, panel, reportNew, said, signIn } from "./helpers.ts";

test("reports a task, is given it, and reports it done", async ({ page }) => {
  const org = await newOrg();
  await signIn(page, "ana", org);
  await expect(page.getByText("You hold no leases.")).toBeVisible();

  await askForWork(page);
  await expect(said(page)).toContainText("Nothing is ready for you right now.");

  await reportNew(page, "Write the release notes");
  await askForWork(page);
  await expect(said(page)).toContainText("You have “Write the release notes”");

  const lease = panel(page, "Write the release notes");
  await expect(lease).toContainText("default · importance 3");
  await lease.getByLabel("Hours spent").fill("1.5");
  await lease.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("“Write the release notes” is done.");
  await expect(page.getByText("You hold no leases.")).toBeVisible();

  const done = await agent("ana").call("list_tasks", { organization: org.id, state: "done" });
  expect(done.tasks.map((t) => t.title)).toEqual(["Write the release notes"]);
});

test("decomposes a task into parts and keeps the first", async ({ page }) => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Ship the website" }] });
  await signIn(page, "ana", org);
  await askForWork(page);

  const lease = panel(page, "Ship the website");
  await lease.getByLabel("It is").selectOption("decomposed");
  await lease.getByLabel(/Parts, one per line/).fill("[a] Build it\n[b] Deploy it after: a");
  await lease.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("“Ship the website” is now 2 parts; you hold the first.");
  await expect(panel(page, "Build it")).toBeVisible();

  const blocked = await agent("ana").call("list_tasks", { organization: org.id, view: "blocked" });
  expect(blocked.tasks.map((t) => [t.title, t.unmet])).toEqual([["Deploy it", 1]]);
});

test("splitting a task with a deadline asks which parts keep it", async ({ page }) => {
  const org = await newOrg();
  const due = new Date(Date.now() + 86_400_000).toISOString();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Launch", value_curve: { kind: "deadline", due } }] });
  await signIn(page, "ana", org);
  await askForWork(page);
  const lease = panel(page, "Launch");
  await lease.getByLabel("It is").selectOption("decomposed");
  await expect(lease).toContainText("This task has a deadline or is urgent");
  await lease.getByLabel("Keep the first part").uncheck();
  await lease.getByLabel("Parts, one per line").fill("Sell it !urgent\nTidy up");
  await lease.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("is now 2 parts");
  const { tasks } = await agent("ana").call("list_tasks", { organization: org.id, state: "open" });
  expect(tasks.map((t) => [t.title, t.value_curve.kind]).sort()).toEqual([["Sell it", "deadline"], ["Tidy up", "standard"]]);
});

test("reports a failure, and gives a task back", async ({ page }) => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Flaky", importance: 5 }, { title: "Other" }] });
  await signIn(page, "ana", org);

  await askForWork(page);
  const flaky = panel(page, "Flaky");
  await flaky.getByLabel("It is").selectOption("failed");
  await flaky.getByLabel("Because").selectOption("environment");
  await flaky.getByLabel("What went wrong").fill("the runner ran out of disk");
  await flaky.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("“Flaky” failed; it can be tried again in");

  await askForWork(page);
  await panel(page, "Other").getByRole("button", { name: "Give it back" }).click();
  await expect(said(page)).toContainText("Gave back “Other”.");
  await expect(page.getByText("You hold no leases.")).toBeVisible();

  const open = await agent("ana").call("list_tasks", { organization: org.id, view: "ready" });
  expect(open.tasks.map((t) => t.title)).toEqual(["Other"]);
});

test("gives work only to a worker who offers what it needs, and never to two at once", async ({ page, browser }) => {
  const org = await newOrg(["bo"]);
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Type the API", needs: ["ts"] }] });
  await signIn(page, "ana", org);
  await askForWork(page);
  await expect(said(page)).toContainText("needs capabilities you did not offer");
  await askForWork(page, { capabilities: "ts, docs" });
  await expect(said(page)).toContainText("You have “Type the API”");

  const other = await browser.newPage();
  await signIn(other, "bo", org);
  await askForWork(other, { capabilities: "ts" });
  await expect(said(other)).toContainText("Nothing is ready for you right now.");
  await other.close();
});

test("says what was wrong with a report the server refuses", async ({ page }) => {
  await signIn(page, "ana", await newOrg());
  const form = panel(page, "Report work that needs doing");
  await form.getByLabel("Title").fill("Waits for nothing");
  await form.getByLabel("After").fill("tsk_nosuchtask");
  await form.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("not_found");
});
