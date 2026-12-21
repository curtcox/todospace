// Signing in with local mode's credentials, and keeping the session across reloads.
import { expect, test } from "@playwright/test";
import { newOrg, signIn } from "./helpers.ts";

test("refuses an organization id without its prefix, then signs in and out", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Name").fill("ana");
  await page.getByLabel("Organization").fill("demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("An organization id starts with org_");

  const org = newOrg();
  await page.getByLabel("Organization").fill(org);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText(`ana in ${org}`)).toBeVisible();
  await expect(page.getByRole("navigation").getByRole("link", { name: "Work" })).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("refuses a name local mode does not accept", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Name").fill("not a name!");
  await page.getByLabel("Organization").fill(newOrg());
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("unauthenticated");
});

test("keeps the session and the page across a reload", async ({ page }) => {
  const org = newOrg();
  await signIn(page, "ana", org, "/manage");
  await expect(page.getByRole("navigation").getByRole("link", { name: "Manage" })).toHaveAttribute("aria-current", "page");
  await page.reload();
  await expect(page.getByText(`ana in ${org}`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeVisible();
});
