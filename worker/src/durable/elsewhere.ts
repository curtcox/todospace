// Looking at what an organization's tasks wait for in other organizations here (PLAN §5.2), for its
// object, on its alarm. Each is read by leave of the member who said to wait for it, who must still be
// able to read it: what is learned is only the state of a task they named.
import type { TaskState } from "@todospace/spec";
import { memberReads } from "../directory/access.ts";
import type { Env } from "../env.ts";
import type { Look } from "../org/outside.ts";

/** Each of these with its state there; undefined for one that is not there, or not to be read. */
export async function statesElsewhere({ DB, ORG }: Env, looks: readonly Look[]): Promise<{ look: Look; state: TaskState | undefined }[]> {
  // Those with the same reader and organization are looked at together.
  const groups = new Map<string, { organization: string; reader: string; looks: Look[] }>();
  for (const look of looks) {
    const { organization, reader } = look;
    const key = JSON.stringify([organization, reader]);
    const group = groups.get(key) ?? { organization, reader, looks: [] };
    group.looks.push(look);
    groups.set(key, group);
  }
  const found = await Promise.all(
    [...groups.values()].map(async ({ organization, reader, looks }) => {
      const states: Partial<Record<string, TaskState>> = (await memberReads(DB, organization, reader)) ? await ORG.get(ORG.idFromName(organization)).statesOf(looks.map((l) => l.task)) : {};
      return looks.map((look) => ({ look, state: states[look.task] }));
    }),
  );
  return found.flat();
}
