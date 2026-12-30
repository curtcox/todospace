// todospace-report (PLAN §8.7): report what a job found as a task, or add to the task there is for it
// already. Each time, a note on the task has the run and the commit as evidence.
import { LONGEST, cut, type ExternalRef, type InputOf, type ReplyOf, type TaskState, type TodospaceClient } from "../../spec/src/index.ts";
import { artifactsOf } from "./artifacts.ts";
import { Refused, asText, isDryRun, listed, repositoryOf, type Job } from "./job.ts";

type Task = InputOf<"report_needed">["tasks"][number];
type Reported = ReplyOf<"report_needed">["created"][number];

/** How many times over one problem may have come back. Each is looked up by a call of its own. */
const MOST_TIMES = 100;

/** The task the inputs describe, but for its reference. */
function described(job: Job): Task {
  const [queue, importance] = [job.input("queue"), job.input("importance")];
  const [needs, tags] = [listed(job.input("needs")), listed(job.input("tags"))];
  if (!/^\d*$/.test(importance)) throw new Refused(`importance must be a number, not ${importance}`);
  const [workflow, name] = [job.github("WORKFLOW"), job.github("JOB")];
  return {
    title: cut(job.input("title") || `The job ${name} of ${workflow} failed`, LONGEST.title),
    body: cut(job.input("details") || `Reported by the job ${name} of the workflow ${workflow} in ${repositoryOf(job)}. The runs are in this task's notes.`, LONGEST.body),
    ...(queue ? { queue } : {}),
    ...(importance ? { importance: Number(importance) } : {}),
    ...(needs ? { needs } : {}),
    ...(tags ? { tags } : {}),
  };
}

/**
 * Report the task, unless there is an unfinished one for its reference. A problem that is back after
 * its task was done is a new task, about that one: only whoever reported a task may reopen it, and
 * the key a job calls with is made for that run alone.
 */
async function reportOnce(client: TodospaceClient, organization: string, task: Task, { source, id }: ExternalRef, dryRun: boolean): Promise<Reported> {
  let before: string | null = null;
  for (let i = 0; i < MOST_TIMES; i++) {
    const again: Partial<Task> = before === null ? {} : { related_to: before };
    const external: ExternalRef = { source, id: before === null ? id : `${id} after ${before}` };
    const reply: ReplyOf<"report_needed"> = await client.call("report_needed", { organization, tasks: [{ ...task, ...again, external }] }, { dryRun });
    const reported = reply.created[0];
    if (reported === undefined) throw new Error("the instance answered without a task");
    if (!reported.existing || reported.state !== ("done" satisfies TaskState)) return reported;
    before = reported.id;
  }
  throw new Refused(`${id} has come back ${String(MOST_TIMES)} times: give it another id`);
}

export async function report(job: Job, client: TodospaceClient): Promise<void> {
  const organization = job.input("organization");
  const dryRun = isDryRun(job);
  const task = described(job);
  const artifacts = artifactsOf(job);
  const [workflow, name] = [job.github("WORKFLOW"), job.github("JOB")];
  const repository = repositoryOf(job);
  const { id, existing, state } = await reportOnce(client, organization, task, { source: repository, id: job.input("id") || `${workflow}/${name}` }, dryRun);
  const cancelled = existing && state === ("cancelled" satisfies TaskState);
  const run = `${repository}/actions/runs/${job.github("RUN_ID")}/attempts/${job.github("RUN_ATTEMPT")}`;
  if (!dryRun && !cancelled) {
    await client.call("add_note", {
      organization,
      task: id,
      text: `Reported by the job ${name} of ${workflow}, on ${job.github("REF")}.`,
      evidence: [{ kind: "url", ref: run }, { kind: "commit", ref: job.github("SHA") }, ...artifacts],
    });
  }
  job.output("task", dryRun && !existing ? "" : id);
  job.output("created", String(!existing && !dryRun));
  const title = asText(task.title);
  const said = cancelled
    ? `\`${id}\` is for this already, and was cancelled, so nothing was reported: ${title}`
    : existing
      ? `${dryRun ? "Would add" : "Added"} this run to \`${id}\`, which is ${state}: ${title}`
      : dryRun
        ? `Would report a task: ${title}`
        : `Reported \`${id}\`: ${title}`;
  job.summary(`### todospace\n\n${said}`);
}
