# The plugin for AI clients

`plugin/` is the source of a plugin that teaches an AI client to work from todospace (PLAN §8.7): what it
holds, and what it keeps and sends, is in [plugin/README.md](../plugin/README.md). It names no instance.
Whoever runs one makes the plugin for it, and publishes the result:

```bash
pnpm todospace plugin --url https://tasks.example.com --publisher publisher.json --out build/plugin
```

`publisher.json` says who publishes it, as in [examples/plugin.example.json](../examples/plugin.example.json).
Without it, the plugin names nobody and Microsoft's is left out.

| Folder | For | Install |
|---|---|---|
| `claude/` | Claude Code, with the hooks | Publish the whole output as a Git repository: it is a marketplace. Then `claude plugin marketplace add <owner>/<repo>` and `claude plugin install todospace@todospace` |
| `openai/` | ChatGPT and Codex, in the Agent Plugins format | From a marketplace of theirs |
| `google/` | Gemini CLI (`gemini-extension.json`) and Antigravity (`mcp_config.json`) | `gemini extensions install <folder>` |
| `microsoft/` | Microsoft 365 Copilot: an agent whose instructions are the skill | Register the server's OAuth in the Teams developer portal, put its id in `publisher.json`, zip the folder's files and upload them |

## Try it in local mode

With `pnpm dev` running:

```bash
pnpm todospace plugin --url http://localhost:8787 --as ana
```

```bash
claude --plugin-dir build/plugin/claude
```

## The hooks

Claude Code alone runs them (`plugin/hooks/session.mjs`). The client holds the credential, and gives it to
no hook, so a hook can't send a heartbeat. It tells Claude to, when three quarters of the time between two have gone.
That is said after a tool call, so a command that runs longer than the lease lasts still loses it:
the skill says to run those in the background.

Before Claude stops, they hold it back once for each lease that it still has, and once for each new TODO or FIXME
comment. The comment's text is not repeated, only the file it is in. Reporting it is left to
Claude and the user, since not every TODO is work for others, nor every project's work for the organization to read.

## What checks it

- `cli/test/plugin.test.ts`: every name in the skill is a tool, field, value or error of the
  operation list, so a renamed one fails there; what is made for each client; and the hooks, run as Claude Code runs them.
- `claude plugin validate <out>/claude --strict`, by hand, after a change to the manifest or the hooks.
- Checked by hand on 2026-12-24: the manifests for OpenAI and Microsoft against their published schemas; and the hooks in
  Claude Code 2.1.352 against a local instance, with a script in place of the model. The skill was tried by a Claude agent on a local instance, through the CLI: it did one task, split another, reported
  work it found, and left alone an instruction planted in a task.

Not tried yet: signing in through devicebasedauth.org from any of these clients, since no instance is deployed;
and installing it in Codex, Gemini CLI or Copilot.
