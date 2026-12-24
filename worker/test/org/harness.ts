// What the organization's tests share: a fresh organization, its tables, and its operations called
// on its Durable Object as the Worker calls them.
import { env, runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";
import { OPERATION_BY_NAME, validate, type InputOf, type OrgOperationName, type ReplyOf } from "@todospace/spec";
import type { OrgDO } from "../../src/durable/organization.ts";
import type { Env } from "../../src/env.ts";
import { OrgDb, type OrgCall } from "../../src/org/db.ts";
import { ensureOrganization, type OrgReply } from "../../src/org/ops.ts";
import { runWaiting } from "../../src/ops/waiting.ts";
import type { KeyedRequest } from "../../src/replay.ts";

const orgs = (env as unknown as Env).ORG;

export const newOrg = () => `org_${crypto.randomUUID()}`;
export const stubOf = (org: string) => orgs.get(orgs.idFromName(org));

/** Run inside the organization's object, on its tables, as a call by ana now. */
export const inOrg = <T>(org: string, f: (db: OrgDb, call: OrgCall, state: DurableObjectState) => T): Promise<T> =>
  runInDurableObject(stubOf(org), (_o: OrgDO, state) => {
    const db = new OrgDb(state.storage.sql);
    const call = { org, actor: "ana", credential: null, queues: null, capabilities: null, now: Date.now() };
    ensureOrganization(db, call);
    return f(db, call, state);
  });

/** What happened in an organization, by whom and with which credential, oldest first. */
export const eventsOf = (org: string) => inOrg(org, (db) => db.all<{ type: string; actor: string; credential: string | null }>("SELECT type, actor, credential FROM events ORDER BY seq"));

/** An operation's input without the organization, kept per variant of a tagged input. */
export type Body<N extends OrgOperationName> = InputOf<N> extends infer I ? (I extends unknown ? Omit<I, "organization"> : never) : never;

/** An operation's answer as the Worker gets it, refusals included: a call that waits does. */
export const run = <N extends OrgOperationName>(org: string, actor: string, name: N, body: Body<N>, opts: { dryRun?: boolean; now?: number; keyed?: KeyedRequest; as?: Partial<OrgCall> } = {}): Promise<OrgReply> =>
{
  const call = (now: number): OrgCall => ({ org, actor, credential: null, queues: null, capabilities: null, now, ...opts.as });
  return runWaiting(stubOf(org), { name, call: call(opts.now ?? Date.now()), input: { organization: org, ...body }, dryRun: opts.dryRun ?? false, keyed: opts.keyed ?? null }, async () => call(Date.now()));
};

/** An operation's reply from the object, failing the test on a refusal. */
export async function reply<N extends OrgOperationName>(org: string, actor: string, name: N, body: Body<N>): Promise<ReplyOf<N>> {
  const r = await run(org, actor, name, body);
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return parseReply(name, r.json);
}

/** A reply read from the object's JSON. It skipped the runner, which checks replies, so it is checked here. */
export function parseReply<N extends OrgOperationName>(name: N, json: string): ReplyOf<N> {
  const op = OPERATION_BY_NAME.get(name);
  if (!op) throw new Error(`unknown operation ${name}`);
  const { value, problems } = validate(op.reply, JSON.parse(json));
  expect(problems, `${name} reply`).toEqual([]);
  return value as ReplyOf<N>;
}
