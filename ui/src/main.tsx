import { effect } from "@preact/signals";
import { render } from "preact";
import "./callback.ts"; // First: it takes a request out of the address before anything reads that.
import { App } from "./app.tsx";
import { client, signedIn } from "./session.ts";
import "./style.css";
import { registerTools, registryOf } from "./webmcp.ts";

const root = document.getElementById("app");
if (!root) throw new Error("index.html has no #app element");
render(<App />, root);

const registry = registryOf(window, document);
if (registry) {
  effect(() => {
    if (!signedIn.value) return;
    const session = new AbortController();
    void registerTools(registry, () => client.value, session.signal);
    return () => {
      session.abort();
    };
  });
}
