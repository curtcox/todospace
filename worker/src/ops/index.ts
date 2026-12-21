// Every operation's handler. Typed by OperationName, so an operation in spec/src/operations.ts
// without a handler here does not compile (AGENTS.md: one operation list).
import type { OperationName } from "@todospace/spec";
import { whoami } from "./meta.ts";
import type { Handler } from "./types.ts";

export const HANDLERS: Record<OperationName, Handler> = {
  whoami,
};
