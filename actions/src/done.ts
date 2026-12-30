// todospace-done (PLAN §8.7): a pull request merged, so the tasks its description says it closes are done.
import { LONGEST, TASK_ID, TodospaceError, cut, explain, isRecord, validate, type Evidence, type TaskState, type TodospaceClient } from "../../spec/src/index.ts";
import { artifactsOf } from "./artifacts.ts";
import { Refused, asText, isDryRun, type Job } from "./job.ts";

const CLOSES = "Closes-Task";
/** More than anyone means to close at once: past it, the description is wrong. */
const MOST_CLOSED = 50;

/** What a description says it closes: the ids of tasks, each once, and what is not one. Not what is in an HTML comment, as a template's example is. */
export function closedBy(description: string): { tasks: string[]; not: string[] } {
  const said = [...description.replace(/<!--[\s\S]*?(-->|$)/g, "").matchAll(new RegExp(`^[ \\t]*${CLOSES}:(.*)$`, "gim"))].flatMap((m) => (m[1] ?? "").split(/[\s,]+/).filter(Boolean));
  const names = [...new Set(said)];
  const isTask = (name: string) => validate(TASK_ID, name).problems.length === 0;
  return { tasks: names.filter(isTask), not: names.filter((n) => !isTask(n)) };
}

interface Merged {
  description: string;
  /** What to report of each task. */
  report: { notes: string; evidence: Evidence };
}

/** The pull request whose merge started the workflow; null if it was closed without merging. */
function mergedIn(event: Record<string, unknown>): Merged | null {
  const pr = event.pull_request;
  if (!isRecord(pr)) throw new Refused("this runs when a pull request closes: on: pull_request, with types: [closed]");
  if (pr.merged !== true) return null;
  const { title, body, html_url, merge_commit_sha } = pr;
  if (typeof title !== "string" || typeof html_url !== "string" || typeof merge_commit_sha !== "string") throw new Error("the event does not say which pull request merged");
  return {
    description: typeof body === "string" ? body : "",
    report: { notes: cut(`Merged: ${title}`, LONGEST.notes), evidence: [{ kind: "url", ref: html_url }, { kind: "commit", ref: merge_commit_sha }] },
  };
}

const isDoneAlready = (e: unknown): boolean => e instanceof TodospaceError && e.body.reason === "finished" && e.body.state === ("done" satisfies TaskState);

export async function done(job: Job, client: TodospaceClient): Promise<void> {
  const organization = job.input("organization");
  const dryRun = isDryRun(job);
  const merged = mergedIn(job.event());
  const artifacts = artifactsOf(job);
  const { tasks, not } = closedBy(merged?.description ?? "");
  if (merged === null || tasks.length + not.length === 0) {
    job.output("finished", "");
    job.annotate("notice", merged === null ? "The pull request was closed without merging: no task is done" : `The pull request names no task to finish, as "${CLOSES}: tsk_…" would`);
    return;
  }
  if (tasks.length > MOST_CLOSED) throw new Refused(`the pull request names ${String(tasks.length)} tasks, more than the ${String(MOST_CLOSED)} it may finish`);
  const report = { ...merged.report, evidence: [...merged.report.evidence, ...artifacts] };
  const finished: string[] = [];
  const lines: string[] = [];
  const failed = not.map((name) => `${name} is not a task's id`);
  for (const task of tasks) {
    try {
      await client.call("finish_task", { organization, task, ...report }, { dryRun });
      if (!dryRun) finished.push(task);
      lines.push(`- ${dryRun ? "Would finish" : "Finished"} \`${task}\``);
    } catch (e) {
      // The job may have run before.
      if (isDoneAlready(e)) lines.push(`- \`${task}\` was done already`);
      else failed.push(`${task}: ${explain(e)}`);
    }
  }
  job.output("finished", finished.join(" "));
  job.summary(["### todospace", "", ...lines, ...failed.map((f) => `- Not finished: ${asText(f)}`)].join("\n"));
  if (failed.length > 0) throw new Refused(failed.join("\n"));
}
