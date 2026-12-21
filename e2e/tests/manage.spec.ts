// The manager view (ui/src/manage.tsx): outstanding work, who holds what, and the task list.
import { expect, test } from "@playwright/test";
import { agent, newOrg, panel, signIn } from "./helpers.ts";

test("shows open work by view and state, who holds what, and the tasks, filtered", async ({ page }) => {
  const org = await newOrg(["bot", "mia"]);
  const ana = agent("ana");
  await ana.call("report_needed", {
    organization: org.id,
    tasks: [
      { key: "a", title: "Ready one", queue: "docs" },
      { title: "Blocked one", after: ["a"] },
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

  const tasks = panel(page, "Tasks");
  await expect(tasks.getByRole("row")).toHaveCount(4);
  await tasks.getByLabel("View").selectOption("blocked");
  await tasks.getByRole("button", { name: "Show" }).click();
  await expect(tasks.getByRole("row")).toHaveCount(2);
  await expect(tasks.getByRole("row").nth(1)).toContainText("Blocked one");
});
