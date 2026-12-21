// Parts pages share.
import { useSignal } from "@preact/signals";
import type { JSX } from "preact";
import type { Say } from "./forms.ts";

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
