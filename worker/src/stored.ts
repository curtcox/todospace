// Reading back what the Worker stored as JSON.
import { problemsText, validate, type Schema } from "@todospace/spec";

/** A stored value as its schema types it. It was checked before it was kept, so one its schema refuses is a fault here: `what` names it. */
export function stored<T>(schema: Schema<T>, value: unknown, what: string): T {
  const { value: read, problems } = validate(schema, value);
  if (problems.length > 0) throw new Error(`${what} is not what was to be stored: ${problemsText(problems)}`);
  return read;
}

/** The columns that both records of events have: the organization's own, and the directory's. */
export const EVENT_COLUMNS = "seq, at, actor, credential, type, subject, data_json";
