// An organization's export as a Tasklines file (PLAN §8.9): each task a line, parts under what they are
// part of, a section for each queue. What a line can't say is under it, as one line of JSON after "todospace:".
import { DAY_MS, IMPORTANCE, SERVICE_NAME, type OrganizationExport } from "@todospace/spec";
import { needsIn, notesRead, oneLine, sayNotes, sayTitle, tagsIn, termsOfTask, titleRead, wordsOf } from "./terms.ts";
import { statusOf, type Status } from "./there.ts";

type Exported = OrganizationExport["tasks"][number];

const BOX: Record<Status, string> = { open: " ", active: "/", done: "x", cancelled: "-" };

/** The items by what the key gives for each, in order. */
function grouped<T>(items: readonly T[], key: (item: T) => string): (k: string) => T[] {
  const by = new Map<string, T[]>();
  for (const item of items) by.set(key(item), [...(by.get(key(item)) ?? []), item]);
  return (k) => by.get(k) ?? [];
}

/** Names the file can call the workers by, each its own: what their ids begin with, made of what a name may have. */
function namesFor(workers: readonly string[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const id of workers) {
    const base = id.normalize("NFKD").replace(/@.*$/, "").replace(/[^\w-]+/g, "-").replace(/^[^A-Za-z]+|-+$/g, "") || "someone";
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${String(n)}`;
    used.add(name.toLowerCase());
    names.set(id, name);
  }
  return names;
}

const isMidnight = (time: string): boolean => Date.parse(time) % DAY_MS === 0;
const same = (a: readonly string[], b: readonly string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export function tasklinesOf(whole: OrganizationExport): string {
  const { organization, tasks, leases } = whole;
  const ids = new Set(tasks.map((t) => t.id));
  const partsOf = grouped(tasks, (t) => (t.parent !== null && ids.has(t.parent) ? t.parent : ""));
  // What a part waits for because of what it is part of, the file says by where the part is.
  const waitsOf = grouped(whole.edges.filter((e) => e.via === null), (e) => e.task);
  const attemptsOf = grouped(whole.attempts, (a) => a.task);
  const notesOf = grouped(whole.notes, (n) => n.task);
  const leaseOn = grouped(leases, (l) => l.task);
  const outside = new Map(whole.externals.map((x) => [x.id, x]));
  const names = namesFor([...new Set(leases.map((l) => l.worker))]);

  /** What the line and the text under it leave out, or give only roughly. */
  function rest(t: Exported, written: readonly string[]) {
    const { priority, due, start } = termsOfTask({ ...t, after: [] }, () => undefined);
    const waits = waitsOf(t.id).flatMap((e) => outside.get(e.after) ?? []);
    const [lease] = leaseOn(t.id);
    const plainImportance = IMPORTANCE.default + (priority === "high" ? 1 : priority === "low" ? -1 : 0);
    const exactDue = t.value_curve.kind === "standard" || (t.value_curve.kind === "deadline" && due !== undefined && isMidnight(t.value_curve.due));
    const kept = {
      state: statusOf(t) === ("open" satisfies Status) && t.state !== ("open" satisfies Status) ? t.state : undefined,
      title: titleRead(t.title) === t.title ? undefined : t.title,
      body: notesRead(written) === t.body ? undefined : t.body,
      queue: t.queue,
      importance: t.importance === plainImportance ? undefined : t.importance,
      needs: same(needsIn(t.needs), t.needs) ? undefined : t.needs,
      tags: same(tagsIn(t.tags), t.tags) ? undefined : t.tags,
      est: t.est === null || (t.est.p90_h === null && t.est.p50_h === Math.round(t.est.p50_h * 100) / 100) ? undefined : t.est,
      value_curve: exactDue ? undefined : t.value_curve,
      not_before: t.not_before === null || start !== undefined ? undefined : t.not_before,
      waits_outside: waits.length > 0 ? waits.map(({ external, happened_at }) => ({ ...external, happened_at })) : undefined,
      asks: t.asks ?? undefined,
      origin: t.origin ?? undefined,
      related_to: t.related_to ?? undefined,
      next: t.next ?? undefined,
      external: t.external ?? undefined,
      reported_by: t.reported_by,
      created_at: t.created_at,
      lease: lease && { id: lease.id, worker: lease.worker, issued_at: lease.issued_at, heartbeat_at: lease.heartbeat_at, expires_at: lease.expires_at },
      attempts: attemptsOf(t.id).length > 0 ? attemptsOf(t.id).map(({ task: _task, ...a }) => a) : undefined,
      notes: notesOf(t.id).length > 0 ? notesOf(t.id).map(({ task: _task, ...n }) => n) : undefined,
    };
    return JSON.stringify(kept);
  }

  /** A task's lines, with its parts'. */
  function linesOf(t: Exported): string[] {
    const parts = partsOf(t.id);
    const under = new Set(parts.map((p) => p.id));
    const after = waitsOf(t.id).map((e) => e.after).filter((id) => ids.has(id) && !under.has(id));
    const status = statusOf(t);
    const terms = termsOfTask({ ...t, after }, (id) => id);
    const ended = attemptsOf(t.id).flatMap((a) => a.ended_at ?? []).at(-1) ?? t.updated_at;
    const words = wordsOf(terms, terms.after, leaseOn(t.id).flatMap((l) => names.get(l.worker) ?? []));
    const written = sayNotes(t.body);
    return [
      [`- [${BOX[status]}] ${sayTitle(oneLine(t.title))} ^${t.id}`, ...words, ...(status === "done" ? [`done:${ended.slice(0, 10)}`] : [])].join(" "),
      ...[...written, `${SERVICE_NAME}: ${rest(t, written)}`, ...parts.flatMap(linesOf)].map((l) => `  ${l}`),
    ];
  }

  const top = grouped(partsOf(""), (t) => t.queue);
  const queues = [...new Set(partsOf("").map((t) => t.queue))].sort();
  return [
    `# ${oneLine(organization.name)}`,
    "",
    ...(names.size > 0 ? [...[...names].map(([id, name]) => `- @${name} ${id}`), ""] : []),
    ...queues.flatMap((q) => [`## ${q}`, "", ...top(q).flatMap(linesOf), ""]),
  ].join("\n");
}
