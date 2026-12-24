// What run.sh runs: one action, named by its argument.
import { explain } from "../../spec/src/index.ts";
import { clientFor } from "./call.ts";
import { done } from "./done.ts";
import { jobFrom } from "./job.ts";
import { report } from "./report.ts";

const ACTIONS = new Map([["report", report], ["done", done]]);

const job = jobFrom(process.env, (line) => {
  console.log(line);
});
const action = ACTIONS.get(process.argv[2] ?? "");
try {
  if (action === undefined) throw new Error(`name an action: ${[...ACTIONS.keys()].join(" or ")}`);
  await action(job, clientFor(job));
} catch (e) {
  job.annotate("error", explain(e));
  process.exitCode = 1;
}
