// A task's own page (ui/src/task.tsx): finding it, what it says, and what can be done to it.
import { expect, test } from "@playwright/test";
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
  await panel(page, "Edit").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "New name" })).toBeVisible();
  await panel(page, "Cancel this task").getByRole("button", { name: "Cancel it" }).click();
  await expect(said(page)).toHaveText("Cancelled.");
  await panel(page, "Reopen this task").getByRole("button", { name: "Reopen it" }).click();
  await expect(said(page)).toHaveText("Reopened.");
  expect(await agent("ana").call("get_task", { organization: org.id, task: mine[0]?.id ?? "" })).toMatchObject({ title: "New name", tags: ["garden", "wet"], notes: 1, view: "ready" });

  await page.goto(`/manage?task=${created[1]?.id ?? ""}`);
  await panel(page, "Cancel this task").getByRole("button", { name: "Cancel it" }).click();
  await expect(said(page)).toContainText("[forbidden]");
});
