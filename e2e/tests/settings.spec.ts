// An owner's settings (ui/src/settings.tsx), and what they change for everyone else.
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { listenAt, worker } from "@todospace/spec";
import { agent, baseUrl, newOrg, panel, said, signIn, uniqueName } from "./helpers.ts";

test("renames, pauses, declares queues and changes a policy", async ({ page }) => {
  const org = await newOrg(["bot"]);
  const ana = agent("ana");
  await ana.call("report_needed", { organization: org.id, tasks: [{ title: "Waiting" }] });
  await signIn(page, "ana", org, "/settings");

  const name = uniqueName("Garden");
  await panel(page, "Name").getByLabel("What members see it called").fill(name);
  await panel(page, "Name").getByRole("button", { name: "Rename" }).click();
  await expect(page.getByText(`ana in ${name}`)).toBeVisible();

  const giving = panel(page, "Giving out work");
  await giving.getByLabel("Why").fill("Holiday");
  await giving.getByRole("button", { name: "Pause" }).click();
  await expect(giving).toContainText("Holiday");
  expect(await agent("bot").call("ask_for_work", { organization: org.id })).toMatchObject({ reason: "organization_paused" });
  await giving.getByRole("button", { name: "Resume" }).click();
  await expect(said(page)).toHaveText("Work is given out again.");

  const queues = panel(page, "Declared queues");
  await queues.getByLabel("Queue").fill("docs");
  await queues.getByLabel("What goes in it").fill("Words");
  await queues.getByRole("button", { name: "Declare" }).click();
  await expect(queues.getByRole("row", { name: "docs Words" })).toBeVisible();
  await queues.getByRole("button", { name: "Remove" }).click();
  await expect(queues).toContainText("None, so a task may name any queue.");

  const names = panel(page, "Capabilities");
  await names.getByLabel("Capability").fill("TS");
  await names.getByLabel("Also called").fill("typescript");
  await names.getByLabel("Implies").fill("js, node");
  await names.getByLabel("Only people may offer it").check();
  await names.getByRole("button", { name: "Declare" }).click();
  await expect(names.getByRole("row", { name: "ts typescript js, node people only" })).toBeVisible();
  await names.getByRole("button", { name: "Remove" }).click();
  await expect(said(page)).toHaveText("ts means only itself again.");

  const order = panel(page, "The order of work");
  await order.getByLabel("aging_days").fill("0");
  await order.getByRole("button", { name: "Save" }).click();
  await expect(said(page)).toContainText("aging_days");
  await order.getByLabel("aging_days").fill("7");
  await order.getByRole("button", { name: "Save" }).click();
  await expect(said(page)).toHaveText("Saved. First now: Waiting.");
  await expect(order).toContainText("Set by local:ana");
  expect((await ana.call("list_policies", { organization: org.id })).policies.find((p) => p.kind === "scoring")?.settings.aging_days).toBe(7);

  await ana.call("report_needed", { organization: org.id, tasks: [{ title: "Vast", est: { p50: 9 }, needs: ["gpu"] }] });
  const rules = panel(page, "Tasks the system adds");
  await rules.getByLabel("max_task_h").fill("8");
  await rules.getByRole("button", { name: "Save" }).click();
  await expect(said(page)).toHaveText("Saved. With these all along, it would have added a task about: Vast (decompose).");
  const watched = panel(page, "What managers are alerted to");
  // It is found once it has waited a third of a second.
  await expect(async () => {
    await watched.getByLabel("unassignable_h").fill("0.0001");
    await watched.getByRole("button", { name: "Save" }).click();
    await expect(said(page)).toContainText("Found now: 1 ready task waiting over 0.0001 hours for gpu", { timeout: 1000 });
  }).toPass();
});

test("shows managers who has asked for work, and workers no such list or settings", async ({ page }) => {
  const org = await newOrg(["bot"]);
  await agent("bot").call("ask_for_work", { organization: org.id, status: { capabilities: ["ts"] } });
  await signIn(page, "ana", org, "/manage");
  await expect(panel(page, "Workers").getByRole("row", { name: /local:bot just now ts 0/ })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(page, "bot", org, "/manage");
  await expect(panel(page, "Tasks")).toBeVisible();
  await expect(panel(page, "Workers")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
});

test("asks an owner who signed in a while ago to do so again, and keeps what they typed", async ({ page }) => {
  const org = await newOrg();
  await signIn(page, "ana", org, "/settings");
  const queues = panel(page, "Declared queues");
  // Local mode's names are never asked, so the server's answer to an old session is put in once.
  const said = { error: { code: "step_up_required", message: "sign in again to show that it is you, then do this again", reason: "sign_in_again", sign_in: "/auth/signin" } };
  await page.route("**/queues/deploy", (route) => route.fulfill({ status: 403, json: said }), { times: 1 });
  await queues.getByLabel("Queue", { exact: true }).fill("deploy");
  await queues.getByLabel("Finishing a task needs a person's approval").check();
  await queues.getByRole("button", { name: "Declare" }).click();

  const again = page.getByRole("link", { name: "Sign in again" });
  await expect(again).toHaveAttribute("href", "/auth/signin?return=%2Fsettings");
  const opened = page.waitForEvent("popup");
  await again.click();
  await expect((await opened).getByRole("heading", { name: "Pretend devicebasedauth.org" })).toBeVisible();
  await expect(again).toBeHidden();

  await queues.getByRole("button", { name: "Declare" }).click();
  await expect(queues.getByRole("row", { name: /deploy/ })).toContainText("finishing needs approval");
});

test("saves everything the organization holds as a file", async ({ page }) => {
  const org = await newOrg(["bot"]);
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Keep me" }] });
  await signIn(page, "ana", org, "/settings");
  const saving = page.waitForEvent("download");
  await panel(page, "Export").getByRole("button", { name: "Export" }).click();
  const file = await saving;
  expect(file.suggestedFilename()).toMatch(new RegExp(`^${org.id}-\\d{4}-\\d\\d-\\d\\d\\.json$`));
  expect(JSON.parse(await readFile(await file.path(), "utf8"))).toMatchObject({ format: "todospace-export", organization: { id: org.id }, tasks: [{ title: "Keep me" }], members: [{ principal: "local:ana" }, { principal: "local:bot" }] });
  await expect(said(page)).toContainText("Saved as");
});

test("deletes the organization by its name, and brings it back", async ({ page }) => {
  const org = await newOrg(["bot"]);
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Still here" }] });
  await signIn(page, "ana", org, "/settings");
  const leaving = panel(page, "Delete this organization");
  const name = (await agent("ana").call("list_my_organizations", {})).organizations.find((o) => o.id === org.id)?.name ?? "";
  await leaving.getByLabel("Type its name").fill("Something else");
  await expect(leaving.getByRole("button", { name: "Delete" })).toBeDisabled();
  await leaving.getByLabel("Type its name").fill(name);
  await leaving.getByRole("button", { name: "Delete" }).click();

  const mine = panel(page, "Deleted").getByRole("listitem").filter({ hasText: name });
  await expect(mine).toContainText("deleted by local:ana");
  await expect(agent("bot").call("ask_for_work", { organization: org.id })).rejects.toThrow("was deleted");
  const saving = page.waitForEvent("download");
  await mine.getByRole("button", { name: "Export" }).click();
  expect(JSON.parse(await readFile(await (await saving).path(), "utf8"))).toMatchObject({ tasks: [{ title: "Still here" }] });
  await mine.getByRole("button", { name: "Bring back" }).click();
  await expect(said(page)).toHaveText(`${name} is back.`);
  await expect(mine).toHaveCount(0);
  await page.getByRole("button", { name }).click();
  expect(await agent("bot").call("ask_for_work", { organization: org.id })).toMatchObject({ outcome: "task" });
});

test("shows what was spent, and holds the organization to a budget", async ({ page }) => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Ship" }] });
  await signIn(page, "ana", org, "/settings");
  const money = panel(page, "Money");
  await expect(money).toContainText("local:ana pays");
  await expect(money.getByRole("row", { name: /task reported/ })).toContainText("1 ×");
  await money.getByLabel("Dollars a month").fill("0.00005");
  await money.getByRole("button", { name: "Set budget" }).click();
  await expect(money).toContainText("$0.00005");
  await expect(agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "More" }] })).rejects.toThrow("budget");
  await money.getByRole("button", { name: "Have nobody pay" }).click();
  await expect(money).toContainText("Nobody pays");
  // The page still opens, to put it right.
  await page.reload();
  await money.getByRole("button", { name: "Pay from my account" }).click();
  await expect(money).toContainText("local:ana pays");
  await money.getByRole("button", { name: "Set budget" }).click();
  await expect(money).toContainText("no limit");
  await page.reload();
  await expect(panel(page, "Money")).toContainText("no limit");
  await expect(page.locator(".panel").filter({ hasText: "Queues" })).not.toHaveCount(0);
});

test("sets where alerts are sent, trying the token, and stops", async ({ page }) => {
  const org = await newOrg();
  await signIn(page, "ana", org, "/settings");
  const where = panel(page, "Where alerts are sent");
  await where.getByLabel("Topic").fill(`@ana/${org.id.slice(-20)}`);
  await where.getByLabel("Token").fill("se_e2e");
  await where.getByLabel("Send ids only, no titles or names").check();
  await where.getByRole("button", { name: "Save" }).click();
  await expect(said(page)).toHaveText(`Alerts go to @ana/${org.id.slice(-20)} now. A message there says so.`);
  await expect(where).toContainText("set by local:ana just now");
  await expect(where.getByLabel("Token")).toHaveValue("");
  expect((await agent("ana").call("get_alert_topic", { organization: org.id })).sent_to).toMatchObject({ ids_only: true, problem: null });
  // Again without a token, for the same topic.
  await where.getByLabel("Send ids only, no titles or names").uncheck();
  await where.getByRole("button", { name: "Save" }).click();
  await expect(said(page)).toHaveText(`Alerts go to @ana/${org.id.slice(-20)} now.`);
  await where.getByRole("button", { name: "Stop sending" }).click();
  await expect(said(page)).toHaveText("Alerts are sent nowhere now.");
  await expect(where.getByRole("button", { name: "Stop sending" })).toHaveCount(0);
});

test("sets where idle workers are woken from, and one asleep there is woken by new work", async ({ page }) => {
  const org = await newOrg();
  await signIn(page, "ana", org, "/settings");
  const where = panel(page, "Where idle workers are woken from");
  await where.getByLabel("Topic").fill(`@ana/${org.id.slice(-20)}`);
  await where.getByLabel("Token").fill("se_e2e");
  await where.getByRole("button", { name: "Save" }).click();
  await expect(said(page)).toHaveText(`Idle workers are woken from @ana/${org.id.slice(-20)} now. A message there says so.`);

  // The worker's first ask is held no time; then it listens, and asks nothing until it is woken.
  const stop = new AbortController();
  let sleeps = () => undefined as void;
  const asleep = new Promise<void>((resolve) => (sleeps = resolve));
  const listen = listenAt({ token: "se_worker", origin: `${baseUrl()}/dev/subetha` });
  const done: string[] = [];
  const working = worker(
    {
      client: agent("ana"),
      organization: org.id,
      ask: { wait_s: 0 },
      stop: stop.signal,
      sleep: (wake, stopped) => {
        sleeps();
        return listen(wake, stopped);
      },
    },
    async (task) => {
      done.push(task.title);
      stop.abort();
      return { outcome: "done" };
    },
  );
  await asleep;
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Wake up" }] });
  expect(await working).toBe(true);
  expect(done).toEqual(["Wake up"]);
  await where.getByRole("button", { name: "Stop sending" }).click();
  await expect(said(page)).toHaveText("Idle workers are not woken now: they ask again themselves.");
});

test("makes an organization public, accepts what someone reports to it, and blocks them", async ({ page }) => {
  const org = await newOrg();
  const [ana, eve] = [agent("ana"), agent("eve")];
  await expect(eve.call("list_tasks", { organization: org.id })).rejects.toThrow("is not a member");
  await signIn(page, "ana", org, "/settings");
  const seen = panel(page, "Who can see it");
  await expect(panel(page, "Blocked reporters")).toHaveCount(0);
  await expect(seen.getByRole("button", { name: "Make it public" })).toBeDisabled();
  await seen.getByLabel("Type its name").fill(org.name);
  await seen.getByRole("button", { name: "Make it public" }).click();
  await expect(said(page)).toContainText("Public: anyone can read a copy");
  const report = (title: string) => eve.call("report_needed", { organization: org.id, tasks: [{ title, body: "It says so" }] });
  await expect(report("Odd")).rejects.toThrow("takes no reports");
  const queues = panel(page, "Declared queues");
  await queues.getByLabel("Queue", { exact: true }).fill("default");
  await queues.getByLabel("people who are no members may report").check();
  await queues.getByRole("button", { name: "Declare" }).click();
  await expect(queues.getByRole("row", { name: "default people who are no members may report here" })).toBeVisible();
  const { created } = await report("Odd");
  await report("Odder");
  await page.goto("/manage");
  const offered = panel(page, "Reported by people who are no members");
  await offered.getByRole("listitem").filter({ hasText: "Odder" }).getByRole("button", { name: "Decline" }).click();
  await expect(said(page)).toHaveText("Not accepted: Odder");
  await expect(offered.getByRole("listitem")).toHaveCount(1);
  await expect(offered).toContainText("It says so");
  await offered.getByRole("button", { name: "Accept" }).click();
  await expect(offered).toHaveCount(0);
  expect(await ana.call("get_task", { organization: org.id, task: created[0]?.id ?? "" })).toMatchObject({ view: "ready", by_outsider: true });
  await page.goto("/settings");
  const blocked = panel(page, "Blocked reporters");
  await blocked.getByLabel("Who").fill("local:eve");
  await blocked.getByLabel("Why").fill("Spam");
  await blocked.getByRole("button", { name: "Block" }).click();
  await expect(blocked.getByRole("row", { name: "local:eve Spam" })).toBeVisible();
  await expect(report("Oddest")).rejects.toThrow("Spam");
  await blocked.getByRole("button", { name: "Unblock" }).click();
  await expect(said(page)).toHaveText("local:eve may report work again.");
  await page.goto(`/manage?task=${created[0]?.id ?? ""}`);
  await expect(page.getByText("by local:eve, who is no member")).toBeVisible();
  await page.goto("/settings");
  await seen.getByRole("button", { name: "Make it private" }).click();
  await expect(said(page)).toHaveText("Private: only its members can see it.");
  expect((await ana.call("list_my_organizations", {})).organizations.find((o) => o.id === org.id)?.visibility).toBe("private");
});
