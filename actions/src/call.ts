// Calling an instance from a job: signed by the dba CLI that setup-dba put on the PATH, with the
// key it made there, or with a token it gave.
import { execFile } from "node:child_process";
import { createClient, isPrivate, signedHeaders, type TodospaceClient } from "../../spec/src/index.ts";
import { Refused, type Job } from "./job.ts";

/** What the dba CLI says to send with one request: its proof is good for no other. */
const signed = (method: string, url: string): Promise<Record<string, string>> =>
  new Promise((resolve, reject) => {
    // It writes why it refused to the log itself.
    const dba = execFile("dba", ["headers", method, url], (error, stdout) => {
      if (error === null) resolve(signedHeaders(stdout));
      else reject(new Refused(error.code === "ENOENT" ? "there is no dba CLI to sign with: run setup-dba first, or give a token" : `the dba CLI did not sign the call: does the trust policy cover ${new URL(url).host}?`));
    });
    dba.stderr?.pipe(process.stderr);
  });

export function clientFor(job: Job): TodospaceClient {
  const url = job.input("url");
  if (!URL.canParse(url) || !isPrivate(url)) throw new Refused(`url must be the instance's https address, not "${url}"`);
  const token = job.input("token");
  return createClient({ baseUrl: url, headers: token ? { authorization: `Bearer ${token}` } : signed });
}
