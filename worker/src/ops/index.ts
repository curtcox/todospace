// Every operation's handler. Typed from the operation list, so an operation in
// spec/src/operations.ts without a handler here, or a handler for the wrong input, does not
// compile (AGENTS.md: one operation list).
import type { KnownOperation } from "@todospace/spec";
import { accept_invitation, create_organization, invite_member, list_members, list_my_organizations } from "./directory.ts";
import { whoami } from "./meta.ts";
import { orgHandler } from "./org.ts";
import type { HandlersFor } from "./types.ts";

export const HANDLERS: HandlersFor<KnownOperation> = {
  whoami,
  create_organization,
  list_my_organizations,
  invite_member,
  accept_invitation,
  list_members,
  ask_for_work: orgHandler("ask_for_work"),
  heartbeat: orgHandler("heartbeat"),
  release: orgHandler("release"),
  report_done: orgHandler("report_done"),
  report_needed: orgHandler("report_needed"),
  list_my_leases: orgHandler("list_my_leases"),
  list_tasks: orgHandler("list_tasks"),
  get_outstanding: orgHandler("get_outstanding"),
};
