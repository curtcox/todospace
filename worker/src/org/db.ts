// The organization's SQLite, as the code in this folder uses it, and what every call carries.
import type { EventType } from "@todospace/spec";

/** Who is calling and when: the same for everything one call changes. */
export interface OrgCall {
  org: string;
  /** The principal id, for events and reported_by. */
  actor: string;
  now: number;
}

type Row = Record<string, SqlStorageValue>;

export class OrgDb {
  private readonly sql: SqlStorage;
  constructor(sql: SqlStorage) {
    this.sql = sql;
  }

  all<T extends Row>(query: string, ...args: SqlStorageValue[]): T[] {
    return this.sql.exec<T>(query, ...args).toArray();
  }

  one<T extends Row>(query: string, ...args: SqlStorageValue[]): T | undefined {
    return this.all<T>(query, ...args)[0];
  }

  run(query: string, ...args: SqlStorageValue[]): void {
    this.sql.exec(query, ...args);
  }

  /** Append to the event log (PLAN §2.1). */
  event(call: OrgCall, type: EventType, subject: string | null, data: Record<string, unknown> = {}): void {
    this.run("INSERT INTO events (at, actor, type, subject, data_json) VALUES (?, ?, ?, ?, ?)", call.now, call.actor, type, subject, JSON.stringify(data));
  }
}
