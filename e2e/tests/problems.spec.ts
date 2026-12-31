// "Report a problem" (ui/src/problems.ts): what a person sees before anything is sent, and what is. The instance the tests use
// takes no reports, so here its answers are changed to say that it does, and SubEtha is a stand-in.
import { expect, test, type Page } from "@playwright/test";
import { isRecord } from "@todospace/spec";
import { newOrg, panel, signIn } from "./helpers.ts";

const KEY = { kty: "EC", crv: "P-256", x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" };
const RELAY = "https://subetha.us";

/** Have the instance take reports. Answers what SubEtha is sent. */
async function takesReports(page: Page): Promise<Record<string, unknown>[]> {
  const sent: Record<string, unknown>[] = [];
  const signIns: unknown = await (await page.request.get("/v1/sign-in")).json();
  if (!isRecord(signIns)) throw new Error("no answer about signing in");
  await page.route("**/v1/sign-in", async (route) => {
    await route.fulfill({ json: { ...signIns, problem_reports: { to: { topic: "@op/reports", key: KEY, days: 14 }, relay: RELAY, release: "abc123" } } });
  });
  await page.route((url) => url.pathname === "/" || url.pathname === "/work", async (route) => {
    const res = await route.fetch();
    // As the Worker does where reports are taken (worker/test/reports.test.ts).
    const policy = res.headers()["content-security-policy"]?.replace("connect-src 'self'", `connect-src 'self' ${RELAY}`) ?? "";
    await route.fulfill({ response: res, headers: { ...res.headers(), "content-security-policy": policy } });
  });
  await page.route(`${RELAY}/v1/reports`, async (route) => {
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const body: unknown = route.request().postDataJSON();
    if (!isRecord(body)) return route.abort();
    sent.push(body);
    return route.fulfill({ headers, json: { id: body.id, expires: 2_000_000_000 } });
  });
  return sent;
}

test("offers a report after a fault, shows all of it, and sends it only when told to", async ({ page }) => {
  const sent = await takesReports(page);
  const org = await newOrg();
  await signIn(page, "ana", org);
  await page.route(/\/tasks$/, (route) => route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "this instance is not set up to charge", reason: "ledger_not_set_up" } } }));
  const form = panel(page, "Report work that needs doing");
  await form.getByLabel("Title").fill("Fire Pat Smith");
  await form.getByRole("button", { name: "Report" }).click();
  await page.getByRole("button", { name: "Report it…" }).click();
  const dialog = page.getByRole("dialog", { name: "Report a problem" });
  const shown = dialog.getByLabel("What will be sent");
  await expect(dialog).toContainText("deleted after 14 days");
  await expect(shown).toContainText("/v1/organizations/:organization/tasks");
  await expect(shown).toContainText('"status": 503');
  // Neither what was typed, nor where.
  await expect(shown).not.toContainText("Pat Smith");
  await expect(shown).not.toContainText(org.id);
  await dialog.getByLabel("What went wrong?").fill("I could not report anything");
  await expect(shown).toContainText("I could not report anything");
  expect(sent).toEqual([]);
  await dialog.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByRole("dialog", { name: "Report sent" })).toContainText("The report number is R-");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ topic: "@op/reports" });
  expect(JSON.stringify(sent[0])).not.toContain("could not report");
});

test("can be asked for by someone signed out, and not where no reports are taken", async ({ page, context }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Sign in/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Report a problem" })).toHaveCount(0);
  const other = await context.newPage();
  const sent = await takesReports(other);
  await other.goto("/");
  await other.getByRole("button", { name: "Report a problem" }).click();
  const dialog = other.getByRole("dialog", { name: "Report a problem" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(sent).toEqual([]);
});
