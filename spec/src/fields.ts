// Field schemas that operations' inputs and replies share, so an id or a queue name is described
// the same way wherever it appears.
import { s, type Schema } from "./schema.ts";
import { ID_PREFIXES, type IdKind } from "./tasks.ts";

/** An id of the given kind: its prefix and a ULID (or, for organizations until the directory exists, a name). */
export const idOf = (kind: IdKind, description: string): Schema<string> => s.str({ pattern: `^${ID_PREFIXES[kind]}[0-9A-Za-z_-]{1,64}$`, description });

/** A queue's name. */
export const queueName = (description = "A queue"): Schema<string> => s.str({ pattern: "^[a-z0-9][a-z0-9_-]{0,63}$", description });

/** A capability's name. */
export const capabilityName = (o: { description?: string } = {}): Schema<string> => s.str({ minLength: 1, maxLength: 64, ...o });

/** A task's id. */
export const TASK_ID = idOf("task", "A task");
