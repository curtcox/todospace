/** A loop of ids for each group of tasks that wait for each other, or for their own parts. */
export function findCycles<T extends { id: string; dependsOn: readonly { id: string }[]; children: readonly string[] }>(tasks: readonly T[], byId: ReadonlyMap<string, T>, ancestors: (task: T) => readonly T[]): string[][];
