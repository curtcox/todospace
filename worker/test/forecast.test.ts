// When work will be done, against the vectors any implementation must meet (spec/vectors/forecast.json).
import { describe, expect, it } from "vitest";
import { HOUR_MS } from "@todospace/spec";
import vectors from "@todospace/spec/vectors/forecast.json" with { type: "json" };
import { forecast } from "../src/analysis/forecast.ts";
import { waitingFor, type ForecastFacts, type ForecastTask } from "../src/analysis/forecast/facts.ts";

const NOW = Date.UTC(2030, 0, 1);
const at = (h: number) => NOW + h * HOUR_MS;

interface Task { id: string; h?: number; p50?: number; p90?: number; key?: number; keys?: number[][]; other?: boolean; as?: string; needs?: string; parent?: string; not_before?: number; due?: number; held?: (string | number)[] }
interface Case { name: string; tasks: Task[]; waits: string[][]; workers: { id: string; can: string[] }[]; past?: (string | number | boolean | null)[][]; done_by: number[][] | null; chain: string[]; left_out?: number[]; missed?: Record<string, number[]> }

const taskOf = (t: Task): ForecastTask => ({
  id: t.id,
  asked: t.other !== true,
  as: (t.as ?? "open") as ForecastTask["as"],
  parent: t.parent ?? null,
  queue: "default",
  needs: t.needs ?? "",
  not_before: t.not_before === undefined ? null : at(t.not_before),
  due: t.due === undefined ? null : at(t.due),
  keys: (t.keys ?? [[0, t.key ?? 0]]).map(([from = 0, key = 0]) => ({ from: at(from), key })),
  p50: t.h ?? t.p50 ?? null,
  p90: t.h ?? t.p90 ?? null,
  ...(t.held ? { held: { worker: String(t.held[0]), since: at(Number(t.held[1])) } } : {}),
});
const factsOf = (c: Case): ForecastFacts => ({
  now: NOW,
  tasks: c.tasks.map(taskOf),
  waits: c.waits as [string, string][],
  workers: c.workers.map((w) => ({ ...w, limit: 1 })),
  past: (c.past ?? []).map(([worker, needs, p50, reported, began, ended, done]) => ({ worker: String(worker), queue: "default", needs: String(needs), p50: p50 as number | null, reported: at(Number(reported)), began: at(Number(began)), ended: at(Number(ended)), done: done === true })),
  default_p50_h: 2,
});
const hoursOf = (f: ReturnType<typeof forecast>) => (f.done_by === null ? null : [f.done_by.p50, f.done_by.p85, f.done_by.p95].map((ms) => (ms! - NOW) / HOUR_MS));

describe("forecast vectors", () => {
  for (const c of vectors.cases as Case[])
    it(c.name, () => {
      const f = forecast(factsOf(c));
      const hours = hoursOf(f);
      if (c.done_by === null) expect(hours).toBeNull();
      else c.done_by.forEach(([least = 0, most = 0], i) => {
        expect(hours?.[i]).toBeGreaterThanOrEqual(least - 1e-5);
        expect(hours?.[i]).toBeLessThanOrEqual(most + 1e-5);
      });
      expect(f.chain.map((l) => l.id)).toEqual(c.chain);
      expect([f.left_out.outside, f.left_out.unable.reduce((n, u) => n + u.tasks, 0)]).toEqual(c.left_out ?? [0, 0]);
      expect(f.missed.map((m) => m.id)).toEqual(Object.keys(c.missed ?? {}));
      for (const { id, chance } of f.missed) {
        const [least = 0, most = 0] = c.missed?.[id] ?? [];
        expect(chance, id).toBeGreaterThanOrEqual(least);
        expect(chance, id).toBeLessThanOrEqual(most);
      }
      expect(forecast(factsOf(c))).toEqual(f);
    });
});

/** Tasks a worker could have, each unsure, in chains of ten. */
const many = (n: number): ForecastFacts => ({
  now: NOW,
  tasks: Array.from({ length: n }, (_, i) => taskOf({ id: `t${String(i).padStart(6, "0")}`, p50: 1 + (i % 5), p90: 4 + (i % 9), key: i % 7, needs: i % 3 === 0 ? "ts" : "" })),
  waits: Array.from({ length: n }, (_, i) => i).filter((i) => i % 10 > 0).map((i) => [`t${String(i).padStart(6, "0")}`, `t${String(i - 1).padStart(6, "0")}`] as const),
  workers: Array.from({ length: 20 }, (_, i) => ({ id: `w${String(i)}`, can: i % 2 === 0 ? ["", "ts"] : [""], limit: 1 })),
  past: [],
  default_p50_h: 2,
});

describe("a forecast", () => {
  it("is later for more work, and sooner with more to do it", () => {
    const [few, more] = [forecast(many(100)), forecast(many(300))];
    const alone = forecast({ ...many(100), workers: many(1).workers.slice(0, 3) });
    expect(more.done_by!.p50!).toBeGreaterThan(few.done_by!.p50!);
    expect(alone.done_by!.p50!).toBeGreaterThan(few.done_by!.p50!);
    for (const f of [few, more, alone]) {
      expect(f.done_by!.p85!).toBeGreaterThan(f.done_by!.p50!);
      expect(f.done_by!.p95!).toBeGreaterThan(f.done_by!.p85!);
    }
  });

  it("holds several tasks at once for a worker who did", () => {
    const past = Array.from({ length: 6 }, (_, i) => ({ worker: "w", queue: "default", needs: "", p50: 1, reported: at(-99), began: at(-6 + 2 * Math.floor(i / 2)), ended: at(-5 + 2 * Math.floor(i / 2)), done: true }));
    const facts = { ...factsOf({ name: "", tasks: [{ id: "a", h: 4 }, { id: "b", h: 4 }], waits: [], workers: [], done_by: null, chain: [] }), past: past.map((p) => ({ ...p, ended: p.began + HOUR_MS })) };
    const by = (limit: number) => forecast({ ...facts, workers: [{ id: "w", can: [""], limit }] }).done_by!.p50!;
    expect(by(4)).toBeLessThan(by(1));
  });

  it("does not say when for what is over ten years off", () => {
    const f = forecast(factsOf({ name: "", tasks: [{ id: "a", h: 200_000 }], waits: [], workers: [{ id: "w", can: [""] }], done_by: null, chain: [] }));
    expect(f).toMatchObject({ tasks: 1, done_by: { p50: null, p85: null, p95: null }, chain: [] });
  });

  it("plays out fewer runs of more tasks", () => {
    expect([forecast(many(10)).runs, forecast(many(3000)).runs]).toEqual([500, 33]);
  });
});

it("counts what waits for a task directly, through others, and for the whole it is a part of", () => {
  const open = (id: string, parent: string | null = null) => ({ id, as: "open" as const, parent });
  const tasks = [open("a"), open("b"), open("c"), { id: "w", as: "whole" as const, parent: null }, open("p", "w"), open("d")];
  const waits = [["b", "a"], ["c", "b"], ["c", "a"], ["d", "w"]] as const;
  expect([...waitingFor(tasks, waits, 1000)]).toEqual([2, 1, 0, 1, 1, 0]);
});
