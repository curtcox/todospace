// Choosing which work the manager page is about.
import { useSignal, type ReadonlySignal } from "@preact/signals";
import type { InputOf } from "@todospace/spec";
import { present } from "./forms.ts";
import { typed } from "./parts.tsx";

/** Which work the page is about; all of it while empty. */
export type Which = Omit<InputOf<"get_outstanding">, "organization">;

/** Choosing which work the page is about. */
export function Filter({ which, show }: { which: ReadonlySignal<Which>; show: (which: Which) => Promise<void> }) {
  const [queue, tag, within, reporter, worker] = [useSignal(""), useSignal(""), useSignal(""), useSignal(""), useSignal("")];
  const submit = (e: Event) => {
    e.preventDefault();
    const [q, t, w, r, h] = [queue, tag, within, reporter, worker].map((f) => f.value.trim());
    void show(present({ queue: q, tag: t, within: w, reported_by: r, worker: h }));
  };
  const w = which.value;
  const only = [
    w.queue !== undefined && `in the queue ${w.queue}`,
    w.tag !== undefined && `tagged ${w.tag}`,
    w.within !== undefined && `${w.within} and its parts`,
    w.reported_by !== undefined && `reported by ${w.reported_by}`,
    w.worker !== undefined && `held by ${w.worker}`,
  ].filter((t) => t !== false);
  return (
    <form class="panel" onSubmit={submit}>
      <h2>Which work</h2>
      <div class="fields">
        <label>
          Queue <input {...typed(queue)} placeholder="any" />
        </label>
        <label>
          Tag <input {...typed(tag)} placeholder="any" />
        </label>
        <label>
          Task, with its parts <input {...typed(within)} placeholder="any" />
        </label>
        <label>
          Reported by <input {...typed(reporter)} placeholder="anyone" />
        </label>
        <label>
          Held by <input {...typed(worker)} placeholder="anyone or nobody" />
        </label>
        <button>Show</button>
      </div>
      <p class="quiet">
        {only.length === 0 ? "Outstanding work, the forecast and flow are of all tasks." : `Outstanding work is only of tasks ${only.join(", ")}.`}
        {w.worker !== undefined && " The forecast and flow are whoever holds them."}
      </p>
    </form>
  );
}
