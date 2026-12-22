// The manager view (ui/src/manage.tsx): outstanding work, who holds what, and the task list.
import { expect, test } from "@playwright/test";
import { LIST_LIMITS } from "@todospace/spec";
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
