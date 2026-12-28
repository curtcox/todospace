// What came of tasks: what was decided or found, the links given for it, and all of that for the
// tasks one waited for, which whoever does it needs.
import type { ComponentChildren } from "preact";
import { contentUrl, isWebAddress, readCid, textHeld, type Evidence, type InputView, type Result } from "@todospace/spec";
import { attempt, pagesOf, present } from "../forms.ts";
import { TaskLink, useList, useMessage } from "../parts.tsx";
import { client, org } from "../session.ts";

export const ResultText = ({ result }: { result: Result | null }) =>
  result && (
    <>
      {result.choice !== undefined && (
        <div>
          <strong>{result.choice}</strong>
        </div>
      )}
      {result.text !== undefined && <div class="body">{result.text}</div>}
    </>
  );

/** Where a link leads: a web address, or where 256t content is served. */
function placeOf({ kind, ref }: Evidence[number]): string | null {
  if (isWebAddress(ref)) return ref;
  const cid = kind === "cid" ? readCid(ref) : null;
  return cid === null ? null : contentUrl(cid.cid);
}

/** Links given as evidence. Content a CID holds itself is shown in its place. */
export const Links = ({ items }: { items: Evidence }) => (
  <>
    {items.map((e) => {
      const held = e.kind === "cid" ? textHeld(e.ref) : null;
      const place = placeOf(e);
      return (
        <div key={`${e.kind} ${e.ref}`} class="body">
          {held === null ? (
            <>
              {e.kind} {place === null ? e.ref : <a href={place} rel="noreferrer">{e.ref}</a>}
            </>
          ) : (
            <span title={e.ref}>“{held}”</span>
          )}
        </div>
      );
    })}
  </>
);

const Input = ({ input: { id, title, state, by, result, notes, evidence } }: { input: InputView }) => (
  <article class="note">
    <p class="quiet">
      <TaskLink id={id} title={title} /> ({state}
      {by !== null && `, by ${by}`})
    </p>
    <ResultText result={result} />
    {notes !== null && <p class="body quiet">{notes}</p>}
    <Links items={evidence} />
  </article>
);

/** Some of the tasks one waited for, given with it, or a page at a time. */
export const Inputs = ({ inputs, children }: { inputs: readonly InputView[]; children?: ComponentChildren }) => (
  <>
    {inputs.map((i) => (
      <Input key={i.id} input={i} />
    ))}
    {children}
  </>
);

/** What came of the tasks one waited for, once it is opened. */
export function CameOf({ task }: { task: string }) {
  const inputs = useList<InputView>();
  const { say, message } = useMessage();
  const load = () =>
    attempt(say, async () => {
      await inputs.show(
        pagesOf(async (after?: string) => {
          const reply = await client.value.call("list_inputs", { organization: org.value, task, ...present({ after }) });
          return { items: reply.inputs, next: reply.next };
        }),
      );
      say(inputs.items.value.length === 0 ? "It waited for nothing." : "");
    });
  return (
    <details onToggle={(e) => void (e.currentTarget.open && load())}>
      <summary>Results from the tasks before it</summary>
      {message}
      <Inputs inputs={inputs.items.value}>{inputs.more}</Inputs>
    </details>
  );
}
