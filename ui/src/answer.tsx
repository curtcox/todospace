// What came of a task, as it is typed: an answer to what the task asks, or what others need of it, and
// links. And asking for an answer, in a task that is reported or edited.
import { useSignal, type Signal } from "@preact/signals";
import { HASHBIN_ORIGIN, LONGEST, MOST, items, links, type Asks, type InputOf, type TaskView } from "@todospace/spec";
import { attempt, present, timeText } from "./forms.ts";
import { TaskLink, typed, useMessage, type Change } from "./parts.tsx";
import { client, org } from "./session.ts";
import { CameOf } from "./task/came.tsx";

/** choice: null for an answer of one's own, and undefined until something is chosen. */
export interface Answer {
  choice: Signal<string | null | undefined>;
  text: Signal<string>;
  links: Signal<string>;
}

export const useAnswer = (): Answer => ({ choice: useSignal<string | null | undefined>(undefined), text: useSignal(""), links: useSignal("") });

/** What was typed, as an operation takes it. */
export function answerOf({ choice, text, links: said }: Answer): Pick<InputOf<"finish_task">, "result" | "evidence"> {
  const result = present({ choice: choice.value ?? undefined, text: text.value.trim() });
  return { ...(Object.keys(result).length > 0 ? { result } : {}), ...present({ evidence: links(said.value) }) };
}

export function AnswerFields({ task, answer }: { task: Pick<TaskView, "id" | "asks">; answer: Answer }) {
  const choices = task.asks?.choices ?? [];
  const chosen = typeof answer.choice.value === "string";
  const option = (value: string | null, label: string) => (
    <label key={label} class="check">
      <input type="radio" required name={`answer ${task.id}`} checked={answer.choice.value === value} onChange={() => (answer.choice.value = value)} /> {label}
    </label>
  );
  return (
    <>
      {choices.length > 0 && (
        <fieldset>
          <legend>Choose one</legend>
          {choices.map((c) => option(c, c))}
          {option(null, "Another answer")}
        </fieldset>
      )}
      <label class="wide">
        {chosen ? "Why" : task.asks ? "Your answer" : "What others need of it: this goes with every task that waits for this one"}
        <textarea rows={2} maxLength={LONGEST.notes} required={task.asks !== null && !chosen} {...typed(answer.text)} />
      </label>
      <label class="wide">
        Links, one per line: web addresses, commits, or t256: links <textarea rows={1} {...typed(answer.links)} />
      </label>
      <Publish to={answer.links} />
    </>
  );
}

/** Puts a long text where anyone can read it, and its link among the others. Only when asked to. */
function Publish({ to }: { to: Signal<string> }) {
  const text = useSignal("");
  const { say, message } = useMessage();
  const publish = () =>
    attempt(say, async () => {
      const { ref, kept_until } = await client.value.call("publish_content", { organization: org.value, text: text.value });
      to.value = [...items(to.value), ref].join("\n");
      text.value = "";
      say(kept_until === null ? "So short a text is in its link, which is added above: nothing was published." : `Published, until ${timeText(kept_until)}. Its link is added above.`);
    });
  return (
    <details>
      <summary>Too long for here?</summary>
      <p class="quiet">
        Publish it at <a href={HASHBIN_ORIGIN}>HashBin</a>, and give the link. <strong>Anyone who has the link can read it, and it can't be taken back.</strong> An owner of the organization sets this up, and pays HashBin.
      </p>
      <label class="wide">
        Text to publish <textarea rows={4} maxLength={MOST.content_bytes} {...typed(text)} />
      </label>
      <button type="button" class="quiet" disabled={text.value === ""} onClick={() => void publish()}>
        Publish it
      </button>
      {message}
    </details>
  );
}

/** The form that answers a task without taking it first. */
export function AnswerForm({ task, change }: { task: Pick<TaskView, "id" | "asks" | "title">; change: Change }) {
  const answer = useAnswer();
  const submit = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      await client.value.call("finish_task", { organization: org.value, task: task.id, ...answerOf(answer) });
      return `Answered “${task.title}”. What waits for it can go on.`;
    });
  };
  return (
    <form onSubmit={submit}>
      <AnswerFields task={task} answer={answer} />
      <button>Answer</button>
    </form>
  );
}

/** A task that waits for an answer, among the others. */
export function Question({ task, change }: { task: TaskView; change: Change }) {
  return (
    <article class="note">
      <h3>
        <TaskLink {...task} />
      </h3>
      {task.body && <p class="body">{task.body}</p>}
      <CameOf task={task.id} />
      <AnswerForm task={task} change={change} />
    </article>
  );
}

const ASKED = "yes";

/** What a task asks, as it is typed: whether it does, and its choices, one a line. */
export const askedAs = (asks: Asks | null) => ({ asks: asks === null ? "" : ASKED, choices: (asks?.choices ?? []).join("\n") });
/** What was typed, as an operation takes it. */
export const asksOf = (asks: string, choices: string): Asks | null => (asks === "" ? null : present({ choices: items(choices) }));

/** Whether whoever does it must answer something, and what they may choose from. */
export function AsksFields({ asks, choices }: { asks: { value: string }; choices: { value: string } }) {
  return (
    <>
      <label class="check wide">
        <input type="checkbox" checked={asks.value !== ""} onChange={(e) => (asks.value = e.currentTarget.checked ? ASKED : "")} /> It needs an answer, such as a decision
      </label>
      {asks.value !== "" && (
        <label class="wide">
          Choices, one per line, or none for an answer in words <textarea rows={3} {...typed(choices)} />
        </label>
      )}
    </>
  );
}
