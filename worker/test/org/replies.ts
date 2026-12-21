// Replies read straight from an organization's object skip the runner, which checks them: these
// tests check them here instead, against the same reply schemas.
import { expect } from "vitest";
import { OPERATION_BY_NAME, validate, type OrgOperationName, type ReplyOf } from "@todospace/spec";

/** An operation's reply from the object's JSON, failing the test unless its reply schema allows it. */
export function parseReply<N extends OrgOperationName>(name: N, json: string): ReplyOf<N> {
  const op = OPERATION_BY_NAME.get(name);
  if (!op) throw new Error(`unknown operation ${name}`);
  const { value, problems } = validate(op.reply, JSON.parse(json));
  expect(problems, `${name} reply`).toEqual([]);
  return value as ReplyOf<N>;
}
