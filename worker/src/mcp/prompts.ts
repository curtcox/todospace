// Prompts (PLAN §8.3): what a person may have their client say to a model.
import { MCP_METHODS, MCP_PROMPTS, type McpPrompt } from "@todospace/spec";
import { organizationsOf } from "../directory/organizations.ts";
import { FRESH, argumentsIn, offered, textArgument, type McpCall, type Methods, type Result } from "./call.ts";
import { RpcError } from "./protocol.ts";

const promptsFor = async (c: McpCall): Promise<readonly McpPrompt[]> => {
  const organizations = await organizationsOf(c.env.DB, c.principal);
  return MCP_PROMPTS.filter((p) => p.scopes.every((scope) => offered(c.principal, organizations, scope)));
};

async function getPrompt(c: McpCall): Promise<Result> {
  const name = textArgument(c.params, "name");
  const prompt = MCP_PROMPTS.find((p) => p.name === name);
  if (!prompt) throw new RpcError("invalid_params", `Unknown prompt: ${name}`);
  const given = argumentsIn(c.params);
  const args: Record<string, string> = {};
  for (const a of prompt.arguments) {
    if (given[a.name] !== undefined) args[a.name] = textArgument(given, a.name);
    else if (a.required) throw new RpcError("invalid_params", `${name} needs ${a.name}`);
  }
  return { description: prompt.description, messages: [{ role: "user", content: { type: "text", text: prompt.text(args) } }] };
}

export const PROMPT_METHODS: Methods = {
  "prompts/list": async (c) => ({ prompts: (await promptsFor(c)).map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: args })), ...FRESH.caller }),
  [MCP_METHODS.getPrompt]: getPrompt,
};
