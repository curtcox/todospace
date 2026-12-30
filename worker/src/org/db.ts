// The organization's SQLite, as the code in this folder uses it, and what every call carries.
import { MINUTE_MS, type EventType } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import type { WorkLimits } from "../analysis/capabilities.ts";
import { allowsQueue } from "../analysis/queues.ts";

/** Whom to charge for a call, and which member made it. */
export interface Payment {
  payer: string | null;
  member: string;
  /** They are no member, and pay for the call themselves (PLAN §2.5): nothing the organization owes, and nothing toward its budgets. */
  outsider?: boolean;
}

/** Who is calling and when: the same for everything one call changes. */
export interface OrgCall extends WorkLimits {
  org: string;
  /** The principal id, for events and reported_by. */
  actor: string;
  /** The member the caller is, or works for; left out, the actor is one. */
  member?: string;
  /** The id of the credential the call came with, for events; null for the system. */
  credential: string | null;
  /** Whether the caller may act on what others reported, where an operation asks; left out, not. */
  others?: boolean;
  /** Whether the caller is a person, and not an agent or a workload: some capabilities are for people only; left out, they are not. */
  person?: boolean;
  /** Whether the caller is no member, and may report only what outsiders.ts allows; left out, they are one. A dry run has no payment to say so. */
  outsider?: boolean;
  /** Whether someone approved this call just now, where a queue needs it (worker/src/org/queues.ts); left out, not. */
  approved?: boolean;
  /** Of the other organizations the call names as what a task waits for, those whose tasks the caller may read; left out, none. */
  reads?: readonly string[];
  /** Left out, the call is not charged for: the system's own. */
  payment?: Payment;
  /** For a held call, looking again: how many more units of waiting to charge for. The call itself was charged when it began. */
  waited?: number;
  now: number;
}

/** The member a principal is, or works for. */
export const memberOf = (principal: string): string => principal.split("/", 1)[0] ?? principal;

export const queueRefused = ({ queues }: OrgCall, queue: string): ApiError =>
  new ApiError("forbidden_queue", `you may not work in the queue ${queue}, only in ${(queues ?? []).join(", ")}`, { queue, queues });

/** Refuse work in, or for, a queue the caller is not allowed (PLAN §7). */
export function requireQueue(call: OrgCall, queue: string): void {
  if (!allowsQueue(call.queues, queue)) throw queueRefused(call, queue);
}

/**
 * Whether an event of each type can make a task ready for someone who is waiting: a task is new, is
 * open again, has changed, or has one fewer to wait for. A new event type must say.
 */
const READIES: Record<EventType, boolean> = {
  "task.reported": true,
  "task.accepted": true,
  "task.done": true,
  "task.decomposed": true,
  "task.failed": true,
  "task.reopened": true,
  "task.cancelled": true,
  // It may be in another queue, need less or start sooner.
  "task.edited": true,
  "task.noted": false,
  "edge.added": false,
  "edge.removed": true,
  "external.satisfied": true,
  "lease.issued": false,
  "lease.extended": false,
  "lease.released": true,
  "lease.expired": true,
  "lease.revoked": true,
  "report.late": false,
  // A higher WIP limit lets a waiting worker have one more.
  "policy.set": true,
  "alert.opened": false,
  "alert.acked": false,
  "alert.muted": false,
  "alert.resolved": false,
  "alert_topic.set": false,
  "alert_topic.removed": false,
  "wake_topic.set": false,
  "wake_topic.removed": false,
  "content_store.set": false,
  "content_store.removed": false,
  "content.published": false,
  "organization.paused": false,
  "organization.resumed": true,
  "queue.declared": false,
  "queue.removed": false,
  // A worker waiting may offer what a task needs by another name.
  "capability.declared": true,
  "capability.removed": false,
  "budget.set": false,
  "reporter.blocked": false,
  "reporter.unblocked": false,
};

/** The event that says only that a lease goes on. They come all day, and change nothing anyone watches for. */
export const HEARTBEAT = "lease.extended" satisfies EventType;

/** New tasks an organization takes in a minute. */
export const TASKS_A_MINUTE = 2000;

type Row = Record<string, SqlStorageValue>;

export class OrgDb {
  private readonly sql: SqlStorage;
  /** The queries of the transaction under way: each counts the rows it has read and written so far. */
  private queries: SqlStorageCursor<Row>[] = [];
  /** What the transaction under way has done, which counts only once it is kept. */
  private pending = { changed: false, readied: false, tasks: 0 };
  private burst = { minute: 0, tasks: 0 };
  private readonly tasksAMinute: number;
  constructor(sql: SqlStorage, tasksAMinute: number = TASKS_A_MINUTE) {
    this.sql = sql;
    this.tasksAMinute = tasksAMinute;
  }

  /** Whether that many new tasks would be taken now. */
  hasRoom(n: number, now: number): boolean {
    const kept = this.burst.minute === Math.floor(now / MINUTE_MS) ? this.burst.tasks : 0;
    return kept + this.pending.tasks + n <= this.tasksAMinute;
  }

  /** Count new tasks. Refused past so many kept in a minute; counted in memory, which lasts while the object is busy. */
  countNewTasks(n: number, now: number): void {
    const minute = Math.floor(now / MINUTE_MS);
    if (this.burst.minute !== minute) this.burst = { minute, tasks: 0 };
    if (!this.hasRoom(n, now)) {
      const retry_after_s = Math.ceil(((minute + 1) * MINUTE_MS - now) / 1000);
      throw new ApiError("rate_limited", `an organization takes at most ${String(this.tasksAMinute)} new tasks a minute`, { retry_after_s, limit: this.tasksAMinute });
    }
    this.pending.tasks += n;
  }

  /**
   * Rows for a reader that may stop early: so many at first, then four times as many each time, so
   * that the rows passed over again stay few. Write nothing until it has stopped. A query half read would
   * stay open after its transaction, and slow every call until it is collected; so each page is read whole.
   */
  *each<T extends Row>(first: number, query: string, ...args: SqlStorageValue[]): Iterable<T> {
    for (let from = 0, size = first; ; from += size, size *= 4) {
      const page = this.all<T>(`${query} LIMIT ? OFFSET ?`, ...args, size, from);
      yield* page;
      if (page.length < size) return;
    }
  }

  /** A transaction begins. */
  begin(): void {
    this.queries = [];
  }

  /** The rows read and written since the transaction began, which is what the organization costs (pricing/costs.ts). */
  get used(): { read: number; written: number } {
    return this.queries.reduce((sum, q) => ({ read: sum.read + q.rowsRead, written: sum.written + q.rowsWritten }), { read: 0, written: 0 });
  }

  /** How much is kept, in bytes. */
  get size(): number {
    return this.sql.databaseSize;
  }

  all<T extends Row>(query: string, ...args: SqlStorageValue[]): T[] {
    const rows = this.sql.exec<T>(query, ...args);
    this.queries.push(rows);
    return rows.toArray();
  }

  one<T extends Row>(query: string, ...args: SqlStorageValue[]): T | undefined {
    return this.all<T>(query, ...args)[0];
  }

  run(query: string, ...args: SqlStorageValue[]): void {
    this.queries.push(this.sql.exec(query, ...args));
  }

  /** Append to the event log (PLAN §2.1). */
  event(call: OrgCall, type: EventType, subject: string | null, data: Record<string, unknown> = {}): void {
    this.run("INSERT INTO events (at, actor, credential, type, subject, data_json) VALUES (?, ?, ?, ?, ?, ?)", call.now, call.actor, call.credential, type, subject, JSON.stringify(data));
    if (type !== HEARTBEAT) this.pending.changed = true;
    if (READIES[type]) this.pending.readied = true;
  }

  /** Whether the transaction under way has changed anything but how long a lease lasts. */
  get changing(): boolean {
    return this.pending.changed;
  }

  /** Whether it may have made work ready. */
  get readying(): boolean {
    return this.pending.readied;
  }

  /** The transaction is over: count what it did if it was kept. Answers whether it changed anything but how long a lease lasts, and may have made work ready. */
  settle(kept: boolean): { changed: boolean; readied: boolean } {
    const { changed, readied, tasks } = this.pending;
    this.pending = { changed: false, readied: false, tasks: 0 };
    if (kept) this.burst.tasks += tasks;
    return { changed: kept && changed, readied: kept && readied };
  }
}
