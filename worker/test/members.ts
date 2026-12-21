// Organizations and members for tests that call through the app, which admits only members of the
// organization an operation names (worker/src/directory.ts).
import { env } from "cloudflare:test";
import type { Role } from "@todospace/spec";
import { addMember, createOrganization } from "../src/directory.ts";
import { plainWrite } from "../src/idempotency.ts";

const db = (env as unknown as { DB: D1Database }).DB;

/** Make the organization (owned by local:owner) with these LocalDev names as members. */
export async function withMembers(org: string, names: readonly string[], roles: readonly Role[] = ["worker"]): Promise<void> {
  const now = Date.now();
  await createOrganization(db, plainWrite(db), { id: "local:owner", kind: "human", displayName: "owner" }, org, now, org);
  for (const name of names) await addMember(db, org, { id: `local:${name}`, kind: "agent", displayName: name }, roles, now);
}
