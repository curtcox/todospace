# todospace for AI clients

todospace hands out tasks to people and AI agents, one worker at a time, and keeps track of them.
With this plugin your AI client can take a task from an organization you belong to, do it, and report
what became of it. It can also report work that it finds along the way as new tasks.

## Use it

1. Install the plugin. The first time a todospace tool is used, sign in when your client asks (in
   Claude Code, with `/mcp`). What it may do there is what you grant then, and you can take it back.
2. Ask for work in your own words, such as "take a task from todospace and do it", or
   "work through the docs queue until there is nothing left". In Claude Code, `/todospace:todospace-worker` does the same.

## What is in it

- **The instance's MCP server**: every todospace operation as a tool.
- **The skill `todospace-worker`**: how to ask for work, keep hold of a task, report it done, split or
  failed, and report other work.
- **Hooks, in Claude Code only**: while a session holds a task, they tell Claude when a heartbeat is due. Before
  Claude stops, they name any task that it still holds, and files where it left a new TODO or FIXME comment. They need Node.js, and do nothing without it.

## What it keeps and sends

The hooks send nothing. In a session that has taken work, they keep the ids of its tasks, and any new TODO
lines with the files they are in, in the plugin's data folder on your computer for a week.

What is reported goes to the instance and can be read by everyone in the organization. The skill asks
you before it reports work from a project that you have not said belongs there. Calls may cost the organization money: `get_prices` says how much.
