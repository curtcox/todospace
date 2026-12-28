// What may be done to a task: changing it, cancelling it, opening it again.
import { useSignal } from "@preact/signals";
import { defined, IMPORTANCE, isSatisfied, list, LONGEST } from "@todospace/spec";
import { askedAs, AsksFields, asksOf } from "../answer.tsx";
import { num, present, typedOver } from "../forms.ts";
import { type Change, SAVED, typed } from "../parts.tsx";
import { client, org } from "../session.ts";
import type { Task } from "./shown.ts";

/** Cancel an unfinished task, or reopen a finished one. */
export function End({ task, change }: { task: Task; change: Change }) {
  const reason = useSignal("");
  const finished = isSatisfied(task.state);
  const submit = async (e: Event) => {
    e.preventDefault();
    const input = { organization: org.value, task: task.id, ...present({ reason: reason.value.trim() }) };
    await change(async () => {
      if (finished) {
        const { reopened } = await client.value.call("reopen_task", input);
        return reopened.length > 1 ? `Reopened, with ${String(reopened.length - 1)} it is a part of.` : "Reopened.";
      }
      const { cancelled } = await client.value.call("cancel_task", input);
      return cancelled.length > 1 ? `Cancelled, with ${String(cancelled.length - 1)} of its parts.` : "Cancelled.";
    });
  };
  const verb = finished ? "Reopen" : "Cancel";
  return (
    <form class="panel" onSubmit={submit}>
      <h2>{verb} this task</h2>
      <p class="quiet">{finished ? "What waited for it waits again." : "Its unfinished parts are cancelled too, whoever holds it loses it, and what waits for it goes on."}
        {!finished && task.every !== null && " It does not repeat after that."}</p>
      <div class="fields">
        <label>
          Why <input {...typed(reason)} />
        </label>
        <button>{verb} it</button>
      </div>
    </form>
  );
}

/** What the form shows of a task: each field as it is typed. */
const asTyped = (t: Task) => ({ title: t.title, body: t.body, queue: t.queue, needs: t.needs.join(", "), importance: String(t.importance), tags: t.tags.join(", "), every: t.every ?? "", ...askedAs(t.asks) });
type Typed = ReturnType<typeof asTyped>;

/** A task's fields. Only those typed in are sent, so that what others change meanwhile stays, and shows here. */
export function Edit({ task, change }: { task: Task; change: Change }) {
  const over = useSignal<Partial<Typed>>({});
  const there = asTyped(task);
  const kept = (k: keyof Typed) => ({
    get value() {
      return over.value[k] ?? there[k];
    },
    set value(text) {
      over.value = typedOver(there, { ...over.value, [k]: text });
    },
  });
  const field = (k: keyof Typed) => typed(kept(k));
  const save = async (e: Event) => {
    e.preventDefault();
    const { title, body, queue, needs, importance, tags, every, asks, choices } = over.value;
    await change(async () => {
      await client.value.call("edit_task", {
        organization: org.value,
        task: task.id,
        ...(title === undefined ? {} : { title: title.trim() }),
        ...defined({ body }),
        ...(queue === undefined ? {} : { queue: queue.trim() }),
        ...(needs === undefined ? {} : { needs: list(needs) }),
        ...(importance === undefined ? {} : { importance: num(importance) ?? task.importance }),
        ...(tags === undefined ? {} : { tags: list(tags) }),
        ...(every === undefined ? {} : { every: every.trim() || null }),
        ...(asks === undefined && choices === undefined ? {} : { asks: asksOf(asks ?? there.asks, choices ?? there.choices) }),
      });
      over.value = {};
      return SAVED;
    });
  };
  return (
    <form class="panel" onSubmit={save}>
      <h2>Edit</h2>
      <label class="wide">
        Title <input required maxLength={LONGEST.title} {...field("title")} />
      </label>
      <label class="wide">
        Details <textarea rows={4} {...field("body")} />
      </label>
      <div class="fields">
        <label>
          Queue <input required {...field("queue")} />
        </label>
        <label>
          Needs <input {...field("needs")} />
        </label>
        <label>
          Importance <input type="number" required min={IMPORTANCE.min} max={IMPORTANCE.max} {...field("importance")} />
        </label>
        <label>
          Tags <input {...field("tags")} />
        </label>
        <label>
          Repeats every <input placeholder="2w, or never" {...field("every")} />
        </label>
      </div>
      <AsksFields asks={kept("asks")} choices={kept("choices")} />
      <button>Save</button>
    </form>
  );
}
