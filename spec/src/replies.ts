// What operations answer, declared as schemas beside the operation list, a file for each area (each operation's reply
// field names one). The Worker's runner checks every reply against its schema, OpenAPI publishes
// them, and their types are read from them: the Worker's handlers are typed to return them and
// the client's call() returns them, so none of these can drift apart.
export * from "./replies/alerts.ts";
export * from "./replies/content.ts";
export * from "./replies/directory.ts";
export * from "./replies/manager.ts";
export * from "./replies/meta.ts";
export * from "./replies/money.ts";
export * from "./replies/owner.ts";
export * from "./replies/public.ts";
export { EXTERNAL_ID, LEASE_GRANT, LEASE_VIEW, PAUSED, TASK_DETAIL, TASK_DETAIL_FIELDS, TASK_VIEW, type LeaseGrant, type LeaseView, type TaskDetail, type TaskView } from "./replies/shared.ts";
export * from "./replies/worker.ts";
