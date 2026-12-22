// Parts pages share.
import { useSignal } from "@preact/signals";
import type { JSX } from "preact";
import { useEffect } from "preact/hooks";
import { attempt, type Say } from "./forms.ts";

/** What a page says about the last thing done: how to say it, and the message to show (nothing while it is empty). */
export function useMessage(): { say: Say; message: JSX.Element | null } {
  const said = useSignal("");
  return {
    say: (text) => {
      said.value = text;
    },
    message: said.value ? (
      <p class="said" role="status">
        {said.value}
      </p>
    ) : null,
  };
}

/** What a page says once what was typed is kept. */
export const SAVED = "Saved.";

/** Make a change, which answers what it did; then show the page as it now is, and say that, or why it was not done. */
export type Change = (what: () => Promise<string>) => Promise<void>;

/** For a page that loads what it shows, and changes it: loads it now, and again after each change. */
export function useChanges(load: () => Promise<void>): { change: Change; message: JSX.Element | null } {
  const { say, message } = useMessage();
  useEffect(() => {
    void attempt(say, load);
  }, []);
  const change: Change = (what) =>
    attempt(say, async () => {
      const done = await what();
      await load();
      say(done);
    });
  return { change, message };
}
