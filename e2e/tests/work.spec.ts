// The worker console (ui/src/work.tsx): report work, ask for it, and report what happened.
import { expect, test } from "@playwright/test";
import { computeCid } from "@todospace/spec";
import { agent, askForWork, newOrg, panel, reportNew, said, signIn } from "./helpers.ts";

test("reports a task, is given it, and reports it done", async ({ page }) => {
  const org = await newOrg();
  await signIn(page, "ana", org);
  await expect(page.getByText("You hold no leases.")).toBeVisible();

  await askForWork(page);
  await expect(said(page)).toContainText("Nothing is ready for you right now.");

  await reportNew(page, "Write the release notes");
  await askForWork(page);
  await expect(said(page)).toContainText("You have “Write the release notes”");

  const lease = panel(page, "Write the release notes");
  await expect(lease).toContainText("default · importance 3");
  await lease.getByLabel("Hours spent").fill("1.5");
  await lease.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("“Write the release notes” is done.");
  await expect(page.getByText("You hold no leases.")).toBeVisible();

  const done = await agent("ana").call("list_tasks", { organization: org.id, state: "done" });
  expect(done.tasks.map((t) => t.title)).toEqual(["Write the release notes"]);
});

test("decomposes a task into parts and keeps the first", async ({ page }) => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Ship the website" }] });
  await signIn(page, "ana", org);
  await askForWork(page);

  const lease = panel(page, "Ship the website");
  await lease.getByLabel("It is").selectOption("decomposed");
  await lease.getByLabel(/Parts, one per line/).fill("[a] Build it\n[b] Deploy it after: a");
  await lease.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("“Ship the website” is now 2 parts; you hold the first.");
  await expect(panel(page, "Build it")).toBeVisible();

  const blocked = await agent("ana").call("list_tasks", { organization: org.id, view: "blocked" });
  expect(blocked.tasks.map((t) => [t.title, t.unmet])).toEqual([["Deploy it", 1]]);
});

test("splitting a task with a deadline asks which parts keep it", async ({ page }) => {
  const org = await newOrg();
  const due = new Date(Date.now() + 86_400_000).toISOString();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Launch", value_curve: { kind: "deadline", due } }] });
  await signIn(page, "ana", org);
  await askForWork(page);
  const lease = panel(page, "Launch");
  await lease.getByLabel("It is").selectOption("decomposed");
  await expect(lease).toContainText("This task has a deadline or is urgent");
  await lease.getByLabel("Keep the first part").uncheck();
  await lease.getByLabel("Parts, one per line").fill("Sell it !urgent\nTidy up");
  await lease.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("is now 2 parts");
  const { tasks } = await agent("ana").call("list_tasks", { organization: org.id, state: "open" });
  expect(tasks.map((t) => [t.title, t.value_curve.kind]).sort()).toEqual([["Sell it", "deadline"], ["Tidy up", "standard"]]);
});

test("reports a failure, and gives a task back", async ({ page }) => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Flaky", importance: 5 }, { title: "Other" }] });
  await signIn(page, "ana", org);

  await askForWork(page);
  const flaky = panel(page, "Flaky");
  await flaky.getByLabel("It is").selectOption("failed");
  await flaky.getByLabel("Because").selectOption("environment");
  await flaky.getByLabel("What went wrong").fill("the runner ran out of disk");
  await flaky.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("“Flaky” failed; it can be tried again in");

  await askForWork(page);
  await panel(page, "Other").getByRole("button", { name: "Give it back" }).click();
  await expect(said(page)).toContainText("Gave back “Other”.");
  await expect(page.getByText("You hold no leases.")).toBeVisible();

  const open = await agent("ana").call("list_tasks", { organization: org.id, view: "ready" });
  expect(open.tasks.map((t) => t.title)).toEqual(["Other"]);
});

test("gives work only to a worker who offers what it needs, and never to two at once", async ({ page, browser }) => {
  const org = await newOrg(["bo"]);
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Type the API", needs: ["ts"] }] });
  await signIn(page, "ana", org);
  await askForWork(page);
  await expect(said(page)).toContainText("needs capabilities you did not offer");
  await askForWork(page, { capabilities: "ts, docs" });
  await expect(said(page)).toContainText("You have “Type the API”");

  const other = await browser.newPage();
  await signIn(other, "bo", org);
  await askForWork(other, { capabilities: "ts" });
  await expect(said(other)).toContainText("Nothing is ready for you right now.");
  await other.close();
});

test("says what was wrong with a report the server refuses", async ({ page }) => {
  await signIn(page, "ana", await newOrg());
  const form = panel(page, "Report work that needs doing");
  await form.getByLabel("Title").fill("Waits for nothing");
  await form.getByLabel("After").fill("tsk_nosuchtask");
  await form.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("not_found");
});

test("shows why it did not take a report beside the form, at the end of a long page", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 420 });
  await signIn(page, "ana", await newOrg());
  // What an instance that was never given its key to tally answers.
  const error = { code: "unavailable", message: "this instance is not set up to charge", reason: "ledger_not_set_up" };
  await page.route(/\/tasks$/, (route) => route.fulfill({ status: 503, json: { error } }));
  const form = panel(page, "Report work that needs doing");
  await form.getByLabel("Title").fill("Unpaid");
  await form.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("not set up to charge");
  await expect(form.getByRole("button", { name: "Report" })).toBeInViewport();
  await expect(said(page)).toBeInViewport({ ratio: 1 });
  await expect(form.getByLabel("Title")).toHaveValue("Unpaid");
});

test("a decision with three choices is made on the page, and goes to whoever does what waits for it", async ({ page }) => {
  const org = await newOrg(["bot"]);
  const reporter = agent("ana");
  const { created } = await reporter.call("report_needed", {
    organization: org.id,
    tasks: [
      { key: "which", title: "Which database?", body: "Load tests are in the wiki", asks: { choices: ["Postgres", "SQLite", "Files"] }, needs: ["decides"] },
      { title: "Set it up", after: ["which"] },
    ],
  });
  await signIn(page, "ana", org);
  const questions = panel(page, "Waiting for an answer");
  const question = questions.getByRole("article").filter({ hasText: "Which database?" });
  await expect(question).toContainText("Load tests are in the wiki");
  // Nothing chosen, nothing sent.
  await question.getByRole("button", { name: "Answer" }).click();
  await expect(question).toBeVisible();
  await question.getByLabel("SQLite").check();
  await question.getByLabel("Why").fill("One file is enough");
  await question.getByRole("button", { name: "Answer" }).click();
  await expect(said(page)).toContainText("Answered “Which database?”");
  await expect(questions).toBeHidden();

  const given = await agent("bot").call("ask_for_work", { organization: org.id });
  expect(given).toMatchObject({ outcome: "task", task: { id: created[1]?.id, inputs: [{ id: created[0]?.id, by: "local:ana", result: { choice: "SQLite", text: "One file is enough" } }] } });
});

test("asks for an answer, gives another than the choices, and sees it with the task that waited", async ({ page }) => {
  const org = await newOrg();
  await signIn(page, "ana", org);
  const form = panel(page, "Report work that needs doing");
  await form.getByLabel("Title").fill("Which colour?");
  await form.getByLabel("It needs an answer").check();
  await form.getByLabel(/^Choices/).fill("Red\nBlue");
  await form.getByRole("button", { name: "Report" }).click();
  const question = panel(page, "Waiting for an answer").getByRole("article");
  await expect(question).toContainText("Which colour?");
  const { questions } = await agent("ana").call("list_questions", { organization: org.id });
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Paint it", after: questions.map((q) => q.id) }] });

  // From the task's own page.
  await question.getByRole("link", { name: "Which colour?" }).click();
  await expect(page.getByText("one of: Red; Blue")).toBeVisible();
  const answer = panel(page, "Answer it");
  await answer.getByLabel("Another answer").check();
  await answer.getByLabel("Your answer").fill("Green, as the door is");
  await answer.getByLabel(/^Links/).fill("https://example.com/door");
  await answer.getByRole("button", { name: "Answer" }).click();
  await expect(said(page)).toContainText("Answered “Which colour?”");
  await expect(panel(page, "Attempts")).toContainText("Green, as the door is");

  await page.getByRole("link", { name: "Work" }).click();
  await askForWork(page);
  const lease = panel(page, "Paint it");
  await expect(lease).toContainText("Green, as the door is");
  await expect(lease.getByRole("link", { name: "https://example.com/door" })).toBeVisible();
  await lease.getByLabel(/^What others need of it/).fill("Two coats");
  await lease.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText("“Paint it” is done.");
});

test("publishes what is too long for a report, once an owner has set it up", async ({ page }) => {
  const org = await newOrg();
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Look into it" }] });
  await signIn(page, "ana", org, "/settings");
  const store = panel(page, "Where long results are published");
  await store.getByLabel("HashBin API key").fill("hbk_pretend");
  await store.getByRole("button", { name: "Save" }).click();
  await expect(store).toContainText("Set by local:ana");
  await store.getByLabel("Publish an audit snapshot each day").check();
  await store.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await agent("ana").call("get_content_store", { organization: org.id })).store?.last_snapshot ?? null).not.toBeNull();
  await page.reload();
  await expect(store).toContainText("audit snapshot was published");
  await expect(store.getByLabel("Publish an audit snapshot each day")).toBeChecked();

  await page.getByRole("link", { name: "Work" }).click();
  await askForWork(page);
  const lease = panel(page, "Look into it");
  await lease.getByText("Too long for here, or a file?").click();
  await lease.getByLabel("Text to publish").fill("What was found. ".repeat(20));
  await lease.getByRole("button", { name: "Publish it" }).click();
  await expect(lease.getByLabel(/^Links/)).toHaveValue(/^t256:[\w-]{94}$/);
  await expect(said(lease)).toContainText("Published, until");
  const links = lease.getByLabel(/^Links/);
  const shot = { name: "shot.png", mimeType: "image/png", buffer: Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256)) };
  await lease.getByLabel(/^Or a file/).setInputFiles({ ...shot, buffer: Buffer.alloc(2 * 1024 * 1024 + 1) });
  await lease.getByRole("button", { name: "Publish it" }).click();
  await expect(said(lease)).toContainText("shot.png is too large");
  await lease.getByLabel(/^Or a file/).setInputFiles(shot);
  await lease.getByRole("button", { name: "Publish it" }).click();
  await expect(links).toHaveValue(new RegExp(`^t256:[\\w-]{94}\nt256:${await computeCid(shot.buffer)}$`));
  await expect(lease.getByRole("button", { name: "Publish it" })).toBeDisabled();
  await lease.getByRole("button", { name: "Report" }).click();
  await expect(page.getByText("“Look into it” is done.")).toBeVisible();
});
