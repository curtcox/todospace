// Parts pages share.
import { useSignal, type ReadonlySignal } from "@preact/signals";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { attempt, doneThenLoaded, type Page, type Say } from "./forms.ts";
import { go, linkTo } from "./route.ts";

/**
 * What a page says about the last thing done: how to say it, and the message to show (nothing while
 * it is empty). It stays in view as the page scrolls, since what was done may be far below it.
 */
export function useMessage(): { say: Say; message: JSX.Element | null } {
  const said = useSignal("");
  return {
    say: (text) => {
      said.value = text;
    },
    message: said.value ? (
      <p class="said stays" role="status">
        {said.value}
      </p>
    ) : null,
  };
}

/** A task's title, which opens its page. */
export function TaskLink({ id, title }: { id: string; title: string }) {
  return (
    <a
      href={linkTo("/manage", id)}
      onClick={(e) => {
        e.preventDefault();
        go("/manage", id);
      }}
    >
      {title}
    </a>
  );
}

/** Rows, each a tr, under the names of what is in them, if they have any. */
export const Table = ({ head, children }: { head?: readonly string[]; children: ComponentChildren }) => (
  <table>
    {head && (
      <thead>
        <tr>
          {head.map((name) => (
            <th key={name}>{name}</th>
          ))}
        </tr>
      </thead>
    )}
    <tbody>{children}</tbody>
  </table>
);

/** What a page says once what was typed is kept. */
export const SAVED = "Saved.";
/** What an empty field for a credential says while there is one, which is never shown. */
export const KEPT = "kept, unless you give another";

/** A text field that keeps what is typed: `<input {...typed(title)} />`, or a textarea or select. */
export const typed = (field: { value: string }) => ({
  value: field.value,
  onInput: (e: { currentTarget: { value: string } }) => {
    field.value = e.currentTarget.value;
  },
});

/** Make a change, which answers what it did; then show the page as it now is, and say that, or why it was not done. */
export type Change = (what: () => Promise<string>) => Promise<void>;

/** For a page that loads what it shows, and changes it: loads it now, and again after each change, made or refused. */
export function useChanges(load: () => Promise<void>): { change: Change; say: Say; message: JSX.Element | null } {
  const { say, message } = useMessage();
  useEffect(() => {
    void attempt(say, load);
  }, []);
  const change: Change = async (what) => {
    say(await doneThenLoaded(what, load));
  };
  return { change, say, message };
}

/** A list shown a page at a time. */
export interface List<T> {
  items: ReadonlySignal<readonly T[]>;
  /** Show this list from its first page. */
  show: (first: () => Promise<Page<T>>) => Promise<void>;
  /** A button for the next page, if there is one. */
  more: JSX.Element | null;
}

/** For a list shown a page at a time. Only the page asked for last is shown, in whatever order they come. */
export function useList<T>(): List<T> {
  const items = useSignal<readonly T[]>([]);
  const next = useSignal<Page<T>["more"]>(null);
  const { say, message } = useMessage();
  const asked = useRef(0);
  const show = async (page: () => Promise<Page<T>>, before: readonly T[] = []) => {
    const turn = ++asked.current;
    const { items: found, more } = await page();
    if (turn !== asked.current) return;
    items.value = [...before, ...found];
    next.value = more;
    say("");
  };
  const { value: ask } = next;
  return {
    items,
    show: (first) => show(first),
    more: ask && (
      <>
        {message}
        <button type="button" class="quiet" onClick={() => void attempt(say, () => show(ask, items.value))}>
          More
        </button>
      </>
    ),
  };
}
