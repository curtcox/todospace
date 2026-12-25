// Another app asks for a task and gets the answer in its own address (docs/callbacks.md).
import { expect, test, type Page } from "@playwright/test";
import { parseCallbackFragment } from "../../ui/vendor/fragment-kit-v0.12.2/src/core/callbacks.js";
import { agent, newOrg, panel, signIn } from "./helpers.ts";

const APP = "https://app.example";
const STATE = "n4bd2OspS7vVsEZr8Hc7Qw";
const asking = (verb: string | null, fragment = "", back = `${APP}/editor?doc=1`) => `/?${new URLSearchParams({ return: back, state: STATE, ...(verb === null ? {} : { verb }) }).toString()}${fragment}`;

/** The app that asks, which only has to be there. */
test.beforeEach(({ page }) => page.route(`${APP}/**`, (route) => route.fulfill({ contentType: "text/html", body: "<h1>The app</h1>" })));

/** What the app was answered. */
async function answered(page: Page): Promise<unknown> {
  await page.waitForURL(`${APP}/editor?doc=1#r1.*`);
  return parseCallbackFragment(new URL(page.url()).hash);
}

test("chooses a task for another app, after signing in", async ({ page }) => {
  const org = await newOrg();
  const { created } = await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Dig the pond" }] });
  await signIn(page, "ana", org, asking(null));
  const origin = new URL(page.url()).origin;
  // Taken out of the address, kept across a reload, and nothing sent yet.
  expect(page.url()).toBe(`${origin}/`);
  await page.reload();
  await expect(panel(page, "Another app is waiting")).toContainText(`${APP} asks you to choose a task`);
  await panel(page, "Choose a task").getByRole("button", { name: "Dig the pond" }).click();
  const id = created[0]?.id ?? "";
  expect(await answered(page)).toEqual({ from: origin, verb: "pick", state: STATE, result: { ok: { task: { organization: org.id, id, title: "Dig the pond", url: `${origin}/manage?task=${id}` } } } });
  // Answered once.
  await page.goto(origin);
  await expect(page.getByText(`ana in ${org.name}`)).toBeVisible();
  await expect(panel(page, "Another app is waiting")).toHaveCount(0);
});

test("reports a task another app wrote, once the person agrees", async ({ page }) => {
  const org = await newOrg();
  const list = async () => (await agent("ana").call("list_tasks", { organization: org.id })).tasks;
  await signIn(page, "ana", org, asking("report", "#title=Fix+the+gate&body=It+%3Cb%3Esticks"));
  const form = panel(page, "Report work that needs doing");
  await expect(form.getByLabel("Details")).toHaveValue("It <b>sticks");
  expect(new URL(page.url()).hash).toBe("");
  expect(await list()).toEqual([]);
  await form.getByLabel("Title").fill("Mend the gate");
  await form.getByRole("button", { name: "Report and go back" }).click();
  expect(await answered(page)).toMatchObject({ verb: "report", result: { ok: { task: { title: "Mend the gate" } } } });
  expect(await list()).toMatchObject([{ title: "Mend the gate" }]);
});

test("goes back without, says what it does not do, or stays", async ({ page }) => {
  await page.goto(asking("pick"));
  await page.getByRole("button", { name: "Go back without" }).click();
  expect(await answered(page)).toMatchObject({ verb: "pick", result: { cancelled: true } });
  await page.goto(asking("sign"));
  await page.getByRole("button", { name: "Go back" }).click();
  expect(await answered(page)).toMatchObject({ verb: "sign", result: { error: { code: "unsupported_verb" } } });
  await page.goto(asking("pick"));
  await page.getByRole("button", { name: "Stay here" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(panel(page, "Another app is waiting")).toHaveCount(0);
});

test("refuses a request it could not answer safely", async ({ page }) => {
  await page.goto(asking("pick", "", "javascript:alert(1)"));
  await expect(page.getByRole("alert")).toContainText("can't be answered");
  await expect(panel(page, "Another app is waiting")).toHaveCount(0);
  expect(new URL(page.url()).search).toBe("");
});

test("says so when the person's roles do not allow it", async ({ page }) => {
  const org = await newOrg(["mia"], ["manager"]);
  await signIn(page, "mia", org, asking("report"));
  await expect(page.getByText("do not allow that")).toBeVisible();
});
