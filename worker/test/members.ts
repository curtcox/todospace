// Organizations and members for tests that call through the app, which admits only members of the
// organization an operation names (worker/src/directory/members.ts).
import { env } from "cloudflare:test";
import type { Role } from "@todospace/spec";
import { accept, invite } from "../src/directory/invitations.ts";
import { createOrganization } from "../src/directory/organizations.ts";
import { plainWrite } from "../src/idempotency.ts";

const db = (env as unknown as { DB: D1Database }).DB;

/** Make the organization (owned by local:owner) with these LocalDev names as members. */
export async function withMembers(org: string, names: readonly string[], roles: readonly Role[] = ["worker"]): Promise<void> {
  const now = Date.now();
  const write = plainWrite(db);
  const change = { by: "local:owner", credential: "localdev", now };
  await createOrganization(db, write, { id: "local:owner", kind: "human", displayName: "owner", pays: true }, org, change, org);
  for (const name of names) {
    const { code } = await invite(db, write, org, { roles: [...roles], queues: null, capabilities: null }, now + 1000, change);
    await accept(db, write, code, { id: `local:${name}`, kind: "agent", displayName: name }, { ...change, by: `local:${name}` });
  }
}
