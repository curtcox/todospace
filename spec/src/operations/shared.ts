// What several areas of the operation list are written with (spec/src/operations.ts).
import { ORGANIZATION_ID, TASK_ID, queueName } from "../fields.ts";
import { defineOperation, type Charge } from "../operation.ts";
import { s } from "../schema.ts";

export const op = defineOperation;
export const organization = ORGANIZATION_ID;
export const task = TASK_ID;
export const queue = queueName();
export const TASKS_PATH = "/v1/organizations/{organization}/tasks";
export const TASK_PATH = `${TASKS_PATH}/{task}` as const;
/** Why some operations on an organization cost nothing. */
export const FREE = {
  owner: "An owner can always see and change who belongs, and stop work",
  money: "Money can always be put right",
} as const;
export const READ = { sku: "read_call" } as const satisfies Charge;
export const WRITE = { sku: "write_call" } as const satisfies Charge;
/** How many items a list operation returns. */
export const LIST_LIMITS = { default: 50, max: 200 } as const;
export const listLimit = s.int({ minimum: 1, maximum: LIST_LIMITS.max, description: `At most this many; default ${String(LIST_LIMITS.default)}` });
export const tag = s.str({ minLength: 1, maxLength: 64 });
