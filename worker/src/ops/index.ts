// Every operation's handler. Typed from the operation list, so an operation in
// spec/src/operations.ts without a handler here, or a handler for the wrong input, does not
// compile (AGENTS.md: one operation list).
import type { KnownOperation } from "@todospace/spec";
import * as billing from "./billing.ts";
import * as directory from "./directory.ts";
import { get_sign_in, whoami } from "./meta.ts";
import { orgHandler } from "./org.ts";
import { set_alert_topic, set_wake_topic } from "./topics.ts";
import type { HandlersFor } from "./types.ts";

export const HANDLERS: HandlersFor<KnownOperation> = {
  whoami,
  get_sign_in,
  ...directory,
  ...billing,
  ask_for_work: orgHandler("ask_for_work"),
  heartbeat: orgHandler("heartbeat"),
  release: orgHandler("release"),
  report_done: orgHandler("report_done"),
  finish_task: orgHandler("finish_task"),
  report_needed: orgHandler("report_needed"),
  cancel_task: orgHandler("cancel_task"),
  edit_task: orgHandler("edit_task"),
  add_edge: orgHandler("add_edge"),
  remove_edge: orgHandler("remove_edge"),
  add_external_edge: orgHandler("add_external_edge"),
  satisfy_external: orgHandler("satisfy_external"),
  reopen_task: orgHandler("reopen_task"),
  add_note: orgHandler("add_note"),
  list_notes: orgHandler("list_notes"),
  list_attempts: orgHandler("list_attempts"),
  list_my_leases: orgHandler("list_my_leases"),
  list_tasks: orgHandler("list_tasks"),
  search_tasks: orgHandler("search_tasks"),
  get_task: orgHandler("get_task"),
  get_outstanding: orgHandler("get_outstanding"),
  get_flow: orgHandler("get_flow"),
  forecast: orgHandler("forecast"),
  explain_task: orgHandler("explain_task"),
  get_graph: orgHandler("get_graph"),
  list_workers: orgHandler("list_workers"),
  get_worker: orgHandler("get_worker"),
  list_events: orgHandler("list_events"),
  list_policies: orgHandler("list_policies"),
  set_policy: orgHandler("set_policy"),
  list_queues: orgHandler("list_queues"),
  create_queue: orgHandler("create_queue"),
  remove_queue: orgHandler("remove_queue"),
  list_alerts: orgHandler("list_alerts"),
  ack_alert: orgHandler("ack_alert"),
  mute_alert: orgHandler("mute_alert"),
  get_alert_topic: orgHandler("get_alert_topic"),
  set_alert_topic,
  remove_alert_topic: orgHandler("remove_alert_topic"),
  get_wake_topic: orgHandler("get_wake_topic"),
  set_wake_topic,
  remove_wake_topic: orgHandler("remove_wake_topic"),
  list_capabilities: orgHandler("list_capabilities"),
  set_capability: orgHandler("set_capability"),
  remove_capability: orgHandler("remove_capability"),
  list_digests: orgHandler("list_digests"),
  system_run: orgHandler("system_run"),
  pause_organization: orgHandler("pause_organization"),
  resume_organization: orgHandler("resume_organization"),
};
