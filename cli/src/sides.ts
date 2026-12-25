// The two sides of a sync, the file's text and todospace, as something to change, and what is told of it:
// each change made, and what could not be, which is left to settle.
import { refusal } from "./call.ts";
import { CannotWrite } from "./edit.ts";
import type { Io } from "./io.ts";
import type { Side } from "./merge.ts";

export class Sides {
  readonly #io: Io;
  readonly dryRun: boolean;
  /** The file's text, as it is to be. */
  text: string;
  /** How many changes were made. */
  done = 0;
  readonly #kept = new Set<string>();
  #left = new Set<string>();

  constructor(io: Io, text: string, dryRun: boolean) {
    this.#io = io;
    this.text = text;
    this.dryRun = dryRun;
  }

  did(ref: string, side: Side, what: string): void {
    this.done++;
    this.#io.out(`${ref}: ${what} ${side === "file" ? "in the file" : "in todospace"}`);
  }

  /** Something is left to settle, as far as this pass can tell. */
  leave(ref: string, why: string): void {
    this.#left.add(`${ref}: ${why}`);
  }
  /** Another pass finds again what is still left, but for what is said so far. */
  keepLeft(): void {
    for (const line of this.#left) this.#kept.add(line);
  }
  passAgain(): void {
    this.#left = new Set(this.#kept);
  }
  get left(): string[] {
    return [...this.#left];
  }

  /** Change todospace. Answers whether it took it; a refusal is told of unless quiet. */
  async push(ref: string, what: string, change: () => Promise<unknown>, { quiet = false } = {}): Promise<boolean> {
    try {
      if (!this.dryRun) await change();
    } catch (e) {
      if (!quiet) this.leave(ref, `todospace did not take it (${what}): ${refusal(e)}`);
      return false;
    }
    this.did(ref, "todospace", what);
    return true;
  }

  /** Change the file's text. Answers whether it took it. */
  write(ref: string, what: string, change: (text: string) => string): boolean {
    try {
      this.text = change(this.text);
    } catch (e) {
      if (!(e instanceof CannotWrite)) throw e;
      this.leave(ref, `${what} in todospace, but the file can't take it: ${e.message}`);
      return false;
    }
    this.did(ref, "file", what);
    return true;
  }
}
