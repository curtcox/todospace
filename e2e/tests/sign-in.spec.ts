// Signing in with local mode's credentials, choosing an organization, and keeping the session
// across reloads.
import { expect, test } from "@playwright/test";
import { agent, newOrg, panel, signIn, uniqueName } from "./helpers.ts";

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

test("is served so that no other site can frame it, and runs under its own policy", async ({ page }) => {
  const complaints: string[] = [];
  page.on("console", (m) => m.type() === "error" && complaints.push(m.text()));
  const headers = (await page.goto("/"))?.headers() ?? {};
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  // Not signed in is a 401, which the browser reports too.
  expect(complaints.filter((c) => !c.includes("401"))).toEqual([]);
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

test("stays signed in when the answer that nobody was comes late", async ({ page }) => {
  const org = await newOrg();
  let release = (): void => undefined;
  const signedIn = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/v1/me", async (route) => {
    if (route.request().headers().authorization === undefined) await signedIn;
    await route.continue();
  });
  const asked = page.waitForRequest("**/v1/me");
  await page.goto("/work");
  await asked;
  await page.getByLabel("Name").fill("ana");
  await page.getByRole("button", { name: "Sign in" }).click();
  const mine = panel(page, "Your organizations").getByRole("button", { name: org.name });
  await expect(mine).toBeVisible();
  const late = page.waitForResponse("**/v1/me");
  release();
  await (await late).finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(mine).toBeVisible();
});

test("says why a kept session did not resume", async ({ page }) => {
  const org = await newOrg();
  await signIn(page, "ana", org);
  await page.route("**/v1/me", (route) => route.abort());
  await page.reload();
  await expect(page.getByRole("alert")).toContainText(/fetch/i);
  await expect(page.getByLabel("Name")).toHaveValue("ana");
  await page.unroute("**/v1/me");
  await page.reload();
  await expect(page.getByText(`ana in ${org.name}`)).toBeVisible();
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

  // A manager may not ask for work, so the Work page is neither linked nor shown.
  await expect(other.getByRole("navigation").getByRole("link", { name: "Manage" })).toBeVisible();
  await expect(other.getByRole("navigation").getByRole("link", { name: "Work" })).toBeHidden();
  await other.goto("/work");
  await expect(other.getByText("what is outstanding, who holds what")).toBeVisible();
  await expect(panel(other, "Give me work")).toBeHidden();

  await other.getByRole("button", { name: "Switch" }).click();
  await panel(other, "Join with an invitation").getByLabel("Code").fill(code);
  await panel(other, "Join with an invitation").getByRole("button", { name: "Join" }).click();
  await expect(other.getByRole("status")).toContainText("not_found");
  await other.close();

  await page.reload();
  await expect(panel(page, "Members").getByRole("row", { name: /dee .*manager/ })).toBeVisible();
});

test("still says why a code was refused when the list of organizations comes later", async ({ page }) => {
  await signIn(page, "ana", await newOrg(), "/members");
  let answer = () => {};
  const refused = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/v1/organizations", async (route) => {
    await refused;
    await route.continue();
  });
  await page.getByRole("button", { name: "Switch" }).click();
  const join = panel(page, "Join with an invitation");
  await join.getByLabel("Code").fill(`inv_${"0".repeat(32)}`);
  await join.getByRole("button", { name: "Join" }).click();
  await expect(page.getByRole("status")).toContainText("not_found");
  const late = page.waitForResponse("**/v1/organizations");
  answer();
  await (await late).finished();
  // Time for the page to have used it.
  await page.waitForTimeout(200);
  await expect(page.getByRole("status")).toContainText("not_found");
});

test("an owner limits a member to a queue, and the member is told", async ({ page, browser }) => {
  const org = await newOrg(["dee"]);
  await signIn(page, "ana", org, "/members");
  const row = panel(page, "Members").getByRole("row", { name: /local:dee/ });
  await row.getByLabel("Queues for dee").fill("docs");
  await row.getByRole("button", { name: "Set" }).first().click();
  await expect(page.getByText("dee works in docs.")).toBeVisible();

  const other = await browser.newPage();
  await signIn(other, "dee", org);
  await expect(panel(other, "Give me work")).toContainText("You work in docs");
  const form = panel(other, "Report work that needs doing");
  await form.getByLabel("Title").fill("Ship");
  await form.getByRole("button", { name: "Report" }).click();
  await expect(other.getByRole("status")).toContainText("forbidden_queue");
  await other.close();

  await row.getByLabel("Queues for dee").fill("");
  await row.getByRole("button", { name: "Set" }).first().click();
  await expect(page.getByText("dee works in every queue.")).toBeVisible();
});

test("an owner limits what a member may offer, and the member is told", async ({ page, browser }) => {
  const org = await newOrg(["dee"]);
  await signIn(page, "ana", org, "/members");
  const row = panel(page, "Members").getByRole("row", { name: /local:dee/ });
  await row.getByLabel("Capabilities of dee").fill("Docs");
  await row.getByLabel("Capabilities of dee").press("Enter");
  await expect(page.getByText("dee may offer docs.")).toBeVisible();

  const other = await browser.newPage();
  await signIn(other, "dee", org);
  const ask = panel(other, "Give me work");
  await expect(ask).toContainText("You may offer docs.");
  await ask.getByLabel("I can do").fill("docs, gpu");
  await ask.getByRole("button", { name: "Give me work" }).click();
  await expect(other.getByRole("status")).toContainText("you may not do work that needs gpu here, only docs");
  await other.close();

  await row.getByLabel("Capabilities of dee").fill("");
  await row.getByLabel("Capabilities of dee").press("Enter");
  await expect(page.getByText("dee may offer anything.")).toBeVisible();
});

test("an owner changes a member's roles, revokes a code, and removes the member", async ({ page }) => {
  const org = await newOrg(["dee"]);
  await signIn(page, "ana", org, "/members");
  const row = panel(page, "Members").getByRole("row", { name: /local:dee/ });
  await row.getByLabel("manager").check();
  await expect(page.getByText("dee is now manager, worker.")).toBeVisible();
  await expect(row.getByLabel("manager")).toBeChecked();

  // Ana is the only owner: the server refuses, and the page shows the roles as they are.
  await panel(page, "Members").getByRole("row", { name: /local:ana/ }).getByLabel("worker").check();
  await panel(page, "Members").getByRole("row", { name: /local:ana/ }).getByLabel("owner").uncheck();
  await expect(page.getByText(/would have no owner/)).toBeVisible();
  await expect(panel(page, "Members").getByRole("row", { name: /local:ana/ }).getByLabel("owner")).toBeChecked();

  await panel(page, "Invite someone").getByRole("button", { name: "Make a code" }).click();
  const code = (await page.locator("code.invitation").textContent()) ?? "";
  const open = panel(page, "Open invitations");
  await open.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText(/its code no longer works/)).toBeVisible();
  await expect(open).toContainText("None");
  await expect(agent("eli").call("accept_invitation", { code })).rejects.toMatchObject({ code: "not_found" });

  await row.getByRole("button", { name: "Remove" }).click();
  await row.getByRole("button", { name: "Remove dee" }).click();
  await expect(page.getByText("Removed dee.")).toBeVisible();
  await expect(panel(page, "Members").getByRole("row", { name: /local:dee/ })).toHaveCount(0);
  await expect(agent("dee").call("list_tasks", { organization: org.id })).rejects.toMatchObject({ code: "not_a_member" });
});

test("signs in with devicebasedauth.org, coming back to the page it left, and signs out", async ({ page }) => {
  const name = uniqueName("Ops");
  await page.goto("/manage");
  await page.getByRole("link", { name: "Sign in with devicebasedauth.org" }).click();
  await page.getByLabel("Account").fill("fay");
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page).toHaveURL(/\/manage$/);
  const make = panel(page, "New organization");
  await make.getByLabel("Name").fill(name);
  await make.getByRole("button", { name: "Make it" }).click();
  await expect(page.getByText(`fay in ${name}`)).toBeVisible();
  await page.reload();
  await expect(page.getByText(`fay in ${name}`)).toBeVisible();
  await page.getByRole("navigation").getByRole("link", { name: "Members" }).click();
  await expect(panel(page, "Members").getByRole("row", { name: /dba:acct_fay.*\(you\)|\(you\).*dba:acct_fay/ })).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in with devicebasedauth.org" })).toBeVisible();
  expect(await page.context().cookies()).toEqual([]);
});

test("says why a sign-in did not work", async ({ page }) => {
  await page.goto("/auth/callback?code=x&state=y");
  await expect(page.getByRole("alert")).toContainText("Try again");
});
