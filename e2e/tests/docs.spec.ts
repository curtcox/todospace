// The documentation, as anyone reads it: without signing in, from its links, and by the addresses others give.
import { expect, test } from "@playwright/test";
import { DOCS_PATHS, OPERATIONS } from "@todospace/spec";
import { newOrg, panel, signIn } from "./helpers.ts";

test("anyone reads the documentation, page by page", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "documentation" }).click();
  await expect(page).toHaveURL(DOCS_PATHS.home);
  await expect(page.getByRole("heading", { name: "The words used here" })).toBeVisible();

  const pages = page.getByRole("navigation", { name: "Documentation" });
  for (const [name, path, heading] of [
    ["User guide", DOCS_PATHS.guide, "Do work"],
    ["API", DOCS_PATHS.api, "The work loop"],
    ["MCP", DOCS_PATHS.mcp, "Connect an AI client"],
    ["WebMCP", DOCS_PATHS.webmcp, "What it is"],
  ] as const) {
    await pages.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(path);
    await expect(page).toHaveTitle(`${name} · todospace`);
    await expect(panel(page, heading)).toBeVisible();
    await expect(pages.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
  }
  await page.goBack();
  await expect(panel(page, "Connect an AI client")).toBeVisible();
  await page.getByRole("link", { name: "todospace", exact: true }).click();
  await expect(page).toHaveTitle("todospace");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("the reference has every operation, each at an address of its own", async ({ page }) => {
  await page.goto(`${DOCS_PATHS.api}#report_done`);
  const one = page.locator("#report_done");
  await expect(one).toBeInViewport();
  await one.getByText("Input").click();
  await expect(one.getByRole("row", { name: "parts[].title" })).toBeVisible();
  await expect(page.locator(".operation")).toHaveCount(OPERATIONS.length);

  await page.getByLabel("Find").fill("wake topic");
  await expect(page.locator(".operation")).not.toHaveCount(OPERATIONS.length);
  await expect(page.locator("#set_wake_topic")).toBeVisible();
  // A link to one that was left out shows it.
  await page.locator("#loop").getByRole("link", { name: "release" }).click();
  await expect(page.locator("#release")).toBeInViewport();
});

test("the commands it shows work as they are, here in local mode", async ({ page, request }) => {
  await page.goto(DOCS_PATHS.api);
  const example = page.locator("#loop pre").first();
  // The page learns that this is local mode a moment after it is shown.
  await expect(example).toContainText("Authorization: LocalDev");
  const shown = await example.textContent();
  const url = /curl -sS '([^']+)'/.exec(shown ?? "")?.[1] ?? "";
  const [name, value] = (/-H '([^']+)'/.exec(shown ?? "")?.[1] ?? "").split(": ");
  const answer = await request.get(url, { headers: { [name ?? ""]: value ?? "" } });
  expect(answer.status()).toBe(200);

  await page.goto(DOCS_PATHS.mcp);
  const [, hello, body] = /curl -sS '([^']+)'[^]*-d '([^]+)'$/.exec((await page.locator("#protocol pre").first().textContent()) ?? "") ?? [];
  const settled = await request.post(hello ?? "", { headers: { authorization: value ?? "", "content-type": "application/json" }, data: body ?? "" });
  expect(await settled.json()).toMatchObject({ result: { serverInfo: { name: "todospace" } } });
});

test("someone signed in goes to the documentation and back", async ({ page }) => {
  const org = await newOrg();
  await signIn(page, "ana", org);
  await page.getByRole("link", { name: "Docs" }).click();
  await expect(page).toHaveURL(DOCS_PATHS.home);
  await page.getByRole("link", { name: "Manage" }).click();
  await expect(panel(page, "Outstanding")).toBeVisible();
});
