// A task's own page (ui/src/task.tsx): finding it, what it says, and what can be done to it.
import { expect, test } from "@playwright/test";
import { LIST_LIMITS } from "@todospace/spec";
import { agent, newOrg, panel, said, signIn } from "./helpers.ts";

test("finds a task by its words, and shows what was tried, noted and waited for", async ({ page }) => {
  const org = await newOrg(["bot", "mia"]);
  const { created } = await agent("ana").call("report_needed", {
    organization: org.id,
    tasks: [{ key: "a", title: "Dig the pond" }, { title: "Fill the pond", body: "With rain", after: ["a"], after_external: [{ source: "weather", id: "rain" }] }, { title: "Paint" }],
  });
  const asked = await agent("bot").call("ask_for_work", { organization: org.id });
  if (asked.outcome !== "task") throw new Error("nothing given");
  await agent("bot").call("report_done", { organization: org.id, lease: asked.lease.id, fence: asked.lease.fence, outcome: "failed", failure: { class: "environment", detail: "No spade" } });

  await signIn(page, "mia", org, "/manage");
  const tasks = panel(page, "Tasks");
  await tasks.getByLabel("Words").fill("rain");
  await tasks.getByRole("button", { name: "Show" }).click();
  await expect(tasks.getByRole("row")).toHaveCount(2);
  await tasks.getByRole("link", { name: "Fill the pond" }).click();

  await expect(page.getByText("it waits for 1 unfinished task and 1 thing outside the organization")).toBeVisible();
  await expect(panel(page, "Waits for")).toContainText("weather rain (outside the organization)");
  await panel(page, "Waits for").getByRole("link", { name: "Dig the pond" }).click();
  await expect(panel(page, "Attempts")).toContainText("environment: No spade");

  // Back goes through the tasks shown, and a task's address opens it.
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Fill the pond" })).toBeVisible();
  await page.goto(`/manage?task=${created[2]?.id ?? ""}`);
  await expect(page.getByRole("heading", { name: "Paint" })).toBeVisible();
});

test("an owner says that something outside has happened, which a member may not", async ({ page }) => {
  const org = await newOrg(["mia"]);
  const { created } = await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Use the kit", after_external: [{ source: "https://example.com/kit", id: "1.2" }] }] });
  const task = `/manage?task=${created[0]?.id ?? ""}`;
  const happened = panel(page, "Waits for").getByRole("button", { name: "It has happened" });

  await signIn(page, "mia", org, task);
  await expect(panel(page, "Waits for")).toContainText("https://example.com/kit 1.2");
  await expect(happened).toHaveCount(0);

  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(page, "ana", org, task);
  await happened.click();
  await expect(page.getByText("It no longer waits for that.")).toBeVisible();
  await expect(panel(page, "Waits for")).toContainText("Nothing unfinished.");
});

test("notes, edits, cancels and reopens a task, and says why not", async ({ page }) => {
  const org = await newOrg(["mia"]);
  const { created } = await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Old name" }, { title: "Ana's own" }] });
  const { created: mine } = await agent("mia").call("report_needed", { organization: org.id, tasks: [{ title: "Mia's", after: [created[0]?.id ?? ""] }] });

  await signIn(page, "mia", org, `/manage?task=${mine[0]?.id ?? ""}`);
  await panel(page, "Notes").getByLabel("Add a note").fill("Look <b>here</b>");
  await panel(page, "Notes").getByRole("button", { name: "Add" }).click();
  await expect(panel(page, "Notes")).toContainText("Look <b>here</b>");
  await panel(page, "Waits for").getByRole("button", { name: "Stop waiting" }).click();
  await expect(panel(page, "Waits for")).toContainText("Nothing unfinished.");
  await panel(page, "Edit").getByLabel("Title").fill("New name");
  await panel(page, "Edit").getByLabel("Tags").fill("garden, wet");
  await panel(page, "Edit").getByLabel("Repeats every").fill("2w");
  await panel(page, "Edit").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "New name" })).toBeVisible();
  await panel(page, "Cancel this task").getByRole("button", { name: "Cancel it" }).click();
  await expect(said(page)).toHaveText("Cancelled.");
  await panel(page, "Reopen this task").getByRole("button", { name: "Reopen it" }).click();
  await expect(said(page)).toHaveText("Reopened.");
  expect(await agent("ana").call("get_task", { organization: org.id, task: mine[0]?.id ?? "" })).toMatchObject({ title: "New name", tags: ["garden", "wet"], every: "2w", notes: 1, view: "ready" });

  await page.goto(`/manage?task=${created[1]?.id ?? ""}`);
  await panel(page, "Cancel this task").getByRole("button", { name: "Cancel it" }).click();
  await expect(said(page)).toContainText("[forbidden]");
});

test("saving a task changes only what was typed", async ({ page }) => {
  const org = await newOrg();
  const ana = agent("ana");
  const { created } = await ana.call("report_needed", { organization: org.id, tasks: [{ title: "Old name", body: "Old details" }] });
  const call = { organization: org.id, task: created[0]?.id ?? "" };
  await signIn(page, "ana", org, `/manage?task=${call.task}`);
  const edit = panel(page, "Edit");
  await edit.getByLabel("Title").fill("New name");
  await ana.call("edit_task", { ...call, body: "New details", queue: "docs" });
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(said(page)).toHaveText("Saved.");
  expect(await ana.call("get_task", call)).toMatchObject({ title: "New name", body: "New details", queue: "docs" });
  await expect(edit.getByLabel("Queue")).toHaveValue("docs");
});

test("a refused change shows the task as it now is", async ({ page }) => {
  const org = await newOrg();
  const ana = agent("ana");
  const { created } = await ana.call("report_needed", { organization: org.id, tasks: [{ title: "Short-lived" }] });
  const call = { organization: org.id, task: created[0]?.id ?? "" };
  await signIn(page, "ana", org, `/manage?task=${call.task}`);
  await expect(panel(page, "Cancel this task")).toBeVisible();
  await ana.call("cancel_task", call);
  await panel(page, "Cancel this task").getByRole("button", { name: "Cancel it" }).click();
  await expect(said(page)).toContainText("cancelled already");
  await expect(panel(page, "Reopen this task")).toBeVisible();
});

test("shows a task's older notes when asked, each once", async ({ page }) => {
  const org = await newOrg();
  const ana = agent("ana");
  const { created } = await ana.call("report_needed", { organization: org.id, tasks: [{ title: "Much discussed" }] });
  const call = { organization: org.id, task: created[0]?.id ?? "" };
  for (let i = 0; i < LIST_LIMITS.default + 2; i++) await ana.call("add_note", { ...call, text: `Note ${String(i)}.` });
  await signIn(page, "ana", org, `/manage?task=${call.task}`);
  const notes = panel(page, "Notes");
  await expect(notes.getByRole("article")).toHaveCount(LIST_LIMITS.default);
  await notes.getByRole("button", { name: "More" }).dblclick();
  await expect(notes.getByText("Note 0.", { exact: true })).toBeVisible();
  await expect(notes.getByRole("article")).toHaveCount(LIST_LIMITS.default + 2);
  await expect(notes.getByRole("button", { name: "More" })).toHaveCount(0);
});
