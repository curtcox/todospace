import { expect, it } from "vitest";
import { due, lastDeployed, type Ask } from "../src/migrations-due.ts";

/** GitHub with these deployments, newest first: a commit, and the states it went through. */
const github = (...deployments: [sha: string, ...states: string[]][]): Ask => (path) => {
  const id = /^deployments\/(\d+)\/statuses/.exec(path)?.[1];
  return Promise.resolve(id === undefined ? deployments.map(([sha], i) => ({ id: i, sha })) : (deployments[Number(id)] ?? []).slice(1).map((state) => ({ state })));
};

it("compares with the newest deployment that succeeded, not one that failed, waits or was refused", async () => {
  const ask = github(["waiting", "waiting"], ["failed", "failure", "in_progress"], ["live", "success", "in_progress"], ["older", "inactive", "success"]);
  expect(await lastDeployed(ask, "production")).toBe("live");
  expect(await lastDeployed(github(["older", "inactive", "success"]), "production")).toBe("older");
  expect(await lastDeployed(github(["failed", "failure"]), "production")).toBeNull();
  expect(await lastDeployed(() => Promise.resolve({ message: "Not Found" }), "production")).toBeNull();
});

it("has nothing to approve only when the migrations are known to be the same", async () => {
  const live = () => Promise.resolve("live");
  expect(await due(live, () => [])).toEqual([]);
  expect(await due(live, (since) => [`${since}.sql`])).toEqual(["live.sql"]);
});

it("asks for a look when it can't tell", async () => {
  expect(await due(() => Promise.resolve(null), () => [])).toEqual(["no earlier deployment is known"]);
  expect(await due(() => Promise.reject(new Error("GitHub answered 500")), () => [])).toEqual(["the last deployment could not be compared: GitHub answered 500"]);
  const gone = () => {
    throw new Error("no such commit");
  };
  expect(await due(() => Promise.resolve("live"), gone)).toEqual(["the last deployment could not be compared: no such commit"]);
});
