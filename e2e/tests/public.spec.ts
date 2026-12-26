// A public organization as people who are no members see it: read without signing in, and reported to.
import { expect, test } from "@playwright/test";
import { agent, newOrg, panel, said } from "./helpers.ts";

test("anyone reads a public organization, and whoever signs in reports to it", async ({ page }) => {
  const org = await newOrg();
  const ana = agent("ana");
  const { created } = await ana.call("report_needed", { organization: org.id, tasks: [{ key: "a", title: "Mow", body: "Short" }, { title: "Rake", after: ["a"] }] });
  await page.goto(`/o/${org.id}`);
  await expect(said(page)).toContainText("no public organization");

  await ana.call("create_queue", { organization: org.id, queue: "default", outsiders: true });
  await ana.call("set_visibility", { organization: org.id, visibility: "public", name: org.name });
  // Its page is made by an alarm, some seconds later.
  await expect(async () => {
    await page.reload();
    await expect(panel(page, "To be done")).toContainText("Mow", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: org.name })).toBeVisible();
  await expect(panel(page, org.name)).toContainText("2 to be done");
  await expect(panel(page, "To be done").getByText("waits for others")).toContainText("after Mow");
  await expect(panel(page, "To be done").getByRole("link", { name: "Mow" })).toHaveAttribute("href", `#${created[0]?.id ?? ""}`);
  await expect(page.getByRole("heading", { name: "Report work that needs doing" })).toHaveCount(0);

  await page.getByLabel("Name").fill("eve");
  await page.getByRole("button", { name: "Sign in" }).click();
  const form = panel(page, "Report work that needs doing");
  await expect(form).toContainText("Anyone may read what you write");
  await form.getByLabel("Title").fill("Water");
  await form.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("Reported “Water”");
  const mine = panel(page, "What you reported");
  await mine.getByRole("button", { name: "Show it" }).click();
  await expect(mine.getByRole("row", { name: "Water waits to be accepted" })).toBeVisible();
  await mine.getByRole("button", { name: "Cancel" }).click();
  await expect(mine.getByRole("row", { name: "Water cancelled" })).toBeVisible();
});
