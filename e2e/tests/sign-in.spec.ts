// Signing in with local mode's credentials, choosing an organization, and keeping the session
// across reloads.
import { expect, test } from "@playwright/test";
import { newOrg, panel, signIn, uniqueName } from "./helpers.ts";

test("signs in, makes an organization, switches away and back, and signs out", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Name").fill("cy");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(panel(page, "Your organizations")).toContainText("You belong to none yet");

  const name = uniqueName("Ops");
  const make = panel(page, "New organization");
  await make.getByLabel("Name").fill(name);
  await make.getByRole("button", { name: "Make it" }).click();
  await expect(page.getByText(`cy in ${name}`)).toBeVisible();
  await expect(page.getByRole("navigation").getByRole("link", { name: "Members" })).toBeVisible();

  await page.getByRole("button", { name: "Switch" }).click();
  await expect(panel(page, "Your organizations")).toContainText("owner");
  await panel(page, "Your organizations").getByRole("button", { name }).click();
  await expect(page.getByText(`cy in ${name}`)).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("refuses a name local mode does not accept", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Name").fill("not a name!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("unauthenticated");
});

test("keeps the session and the page across a reload", async ({ page }) => {
  const org = await newOrg();
  await signIn(page, "ana", org, "/manage");
  await expect(page.getByRole("navigation").getByRole("link", { name: "Manage" })).toHaveAttribute("aria-current", "page");
  await page.reload();
  await expect(page.getByText(`ana in ${org.name}`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeVisible();
});

test("an owner invites someone, who joins with the code once", async ({ page, browser }) => {
  const org = await newOrg();
  await signIn(page, "ana", org, "/members");
  const invite = panel(page, "Invite someone");
  await invite.getByLabel("manager").check();
  await invite.getByLabel("worker").uncheck();
  await invite.getByRole("button", { name: "Make a code" }).click();
  const code = (await page.locator("code.invitation").textContent()) ?? "";
  expect(code).toMatch(/^inv_/);

  const other = await browser.newPage();
  await other.goto("/");
  await other.getByLabel("Name").fill("dee");
  await other.getByRole("button", { name: "Sign in" }).click();
  const join = panel(other, "Join with an invitation");
  await join.getByLabel("Code").fill(code);
  await join.getByRole("button", { name: "Join" }).click();
  await expect(other.getByText(`dee in ${org.name}`)).toBeVisible();
  await expect(other.getByRole("navigation").getByRole("link", { name: "Members" })).toBeHidden();

  await other.getByRole("button", { name: "Switch" }).click();
  await panel(other, "Join with an invitation").getByLabel("Code").fill(code);
  await panel(other, "Join with an invitation").getByRole("button", { name: "Join" }).click();
  await expect(other.getByRole("status")).toContainText("not_found");
  await other.close();

  await page.reload();
  await expect(panel(page, "Members").getByRole("row", { name: /dee .*manager/ })).toBeVisible();
});
