// What the chart of work coming in and going out draws, worked out from get_flow's days. Pure, so it
// is tested without a browser (ui/test/chart.test.ts).
import type { Flow } from "@todospace/spec";

export interface FlowPoint {
  day: string;
  /** Tasks there were to do since the first day: those left from before, and those reported or opened again. */
  came: number;
  /** Tasks done or cancelled since then. What is between the two is unfinished. */
  went: number;
}

export function cumulative(days: Flow["days"]): FlowPoint[] {
  let went = 0;
  return days.map((d) => {
    went += d.done + d.cancelled;
    return { day: d.day, came: went + d.unfinished, went };
  });
}

/** A round number at least as great, whose half is whole: the top of an axis from 0. */
export function axisTop(most: number): number {
  const size = 10 ** Math.floor(Math.log10(Math.max(2, most)));
  return [1, 2, 4, 6, 8, 10].map((n) => n * size).find((n) => n >= most && n % 2 === 0) ?? 10 * size;
}
