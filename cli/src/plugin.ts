// `todospace plugin` (PLAN §8.7): the AI-client plugin for one instance, made from plugin/ for each
// kind of client. The repository names no instance, so what is made does: whoever runs one publishes it.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DISCOVERY_PATHS, HTTPS_ADDRESS, LOCALDEV_SCHEME, LONGEST, isHttps, parseJsonc, problemsText, s, validate, type Infer } from "@todospace/spec";
import { ENV, type GlobalFlag } from "./call.ts";
import { BadFlags, flagName, parseFlags, textFlag } from "./flags.ts";
import { REPO_ROOT } from "./instance.ts";
import type { Io } from "./io.ts";

/** The command, and the folder it reads. */
export const PLUGIN = "plugin";
const SOURCE = join(REPO_ROOT, PLUGIN);
const DEFAULT_OUT = join(REPO_ROOT, "build", PLUGIN);

export const PLUGIN_USAGE = [
  "usage: todospace plugin [--url <address>] [--publisher <file>] [--out <dir>] [--as <name>]",
  "  Makes the plugin for AI clients: the instance's MCP server, and a skill that teaches how to work from it.",
  "  One folder for each kind of client: claude, openai, google, and microsoft if the publisher's file has it.",
  `  --url        The instance's address (default $${ENV.url})`,
  "  --publisher  Who publishes it, as in examples/plugin.example.json",
  "  --out        Where to write it (default build/plugin)",
  "  --as         For local mode: sign Claude Code in by this name",
];
const CONNECTION = { url: "url", as: "as" } as const satisfies Partial<Record<GlobalFlag, GlobalFlag>>;
const FLAGS: readonly string[] = [CONNECTION.url, CONNECTION.as, "publisher", "out"];

const text = (description: string) => s.str({ minLength: 1, maxLength: LONGEST.title, description });
const link = s.str({ maxLength: 300, pattern: HTTPS_ADDRESS });
const PUBLISHER = s.obj({
  publisher: text("Who publishes the plugin"),
  website: link,
  privacy_url: link,
  terms_url: link,
  "support_url?": link,
  "microsoft?": s.obj({
    app_id: s.str({ pattern: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$", description: "The app's id, a UUID you make once" }),
    oauth_reference_id: text("The OAuth registration's id, from the Teams developer portal"),
    accent_color: s.str({ pattern: "^#[0-9a-fA-F]{6}$" }),
    color_icon: text("A 192 by 192 PNG, by its path from this file"),
    outline_icon: text("A 32 by 32 PNG, white on nothing, by its path from this file"),
  }),
});
type Publisher = Infer<typeof PUBLISHER>;

const ABOUT = s.obj({ name: s.str(), title: s.str(), version: s.str(), description: s.str(), repository: s.str(), license: s.str(), keywords: s.arr(s.str()) });
type About = Infer<typeof ABOUT>;

interface Skill {
  name: string;
  text: string;
  body: string;
}
type Files = Record<string, string | Uint8Array>;
interface Made {
  about: About;
  skills: readonly Skill[];
  /** The MCP server's address. */
  mcp: string;
  publisher: Publisher | null;
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const read = (path: string): string => readFileSync(join(SOURCE, path), "utf8");

function readSkill(name: string): Skill {
  const source = read(`skills/${name}/SKILL.md`);
  const parts = /^---\nname: (.+)\ndescription: .+\n---\n\n([\s\S]+)$/.exec(source);
  if (parts?.[1] !== name || parts[2] === undefined) throw new Error(`plugin/skills/${name}/SKILL.md must start with its name and description, a line each`);
  return { name, text: source, body: parts[2] };
}

const skillFiles = (skills: readonly Skill[]): Files => Object.fromEntries(skills.map((skill) => [`skills/${skill.name}/SKILL.md`, skill.text]));
const under = (folder: string, files: Files): Files => Object.fromEntries(Object.entries(files).map(([path, content]) => [`${folder}/${path}`, content]));

/** What Claude's and OpenAI's manifests both say. */
function manifest({ about: { title: _title, ...about }, publisher }: Made) {
  return { ...about, ...(publisher ? { author: { name: publisher.publisher, url: publisher.website }, homepage: publisher.website } : {}) };
}

function claude(m: Made, as: string | undefined): Files {
  const server = { type: "http", url: m.mcp, ...(as === undefined ? {} : { headers: { Authorization: `${LOCALDEV_SCHEME} ${as}` } }) };
  return {
    ".claude-plugin/plugin.json": json({ ...manifest(m), ...(m.publisher ? { privacyPolicyUrl: m.publisher.privacy_url } : {}) }),
    ".mcp.json": json({ mcpServers: { [m.about.name]: server } }),
    "README.md": read("README.md"),
    "hooks/hooks.json": read("hooks/hooks.json"),
    "hooks/session.mjs": read("hooks/session.mjs"),
    ...skillFiles(m.skills),
  };
}

const AGENT_PLUGINS = "https://agent-plugins.org/schemas/1.0.0";

/** ChatGPT and Codex. */
function openai(m: Made): Files {
  const p = m.publisher;
  const shown = { display_name: m.about.title, ...(p ? { privacy_policy_url: p.privacy_url, terms_of_service_url: p.terms_url, ...(p.support_url === undefined ? {} : { support_url: p.support_url }) } : {}) };
  return {
    "plugin.json": json({ $schema: `${AGENT_PLUGINS}/plugin.schema.json`, ...manifest(m), extensions: { "com.openai": shown } }),
    "mcp.json": json({ $schema: `${AGENT_PLUGINS}/mcp.schema.json`, mcpServers: { [m.about.name]: { type: "streamable-http", url: m.mcp } } }),
    ...skillFiles(m.skills),
  };
}

/** Gemini CLI, and Antigravity's own file for the server. */
function google(m: Made): Files {
  const { name, version, description } = m.about;
  return {
    "gemini-extension.json": json({ name, version, description, mcpServers: { [name]: { httpUrl: m.mcp } } }),
    "mcp_config.json": json({ mcpServers: { [name]: { serverUrl: m.mcp } } }),
    ...skillFiles(m.skills),
  };
}

/** The most that Microsoft lets an agent's instructions be. */
const INSTRUCTIONS_MAX = 8000;
const MICROSOFT_SCHEMAS = "https://developer.microsoft.com/json-schemas";

/** Microsoft 365 Copilot: an app package with an agent, whose action is the MCP server. */
function microsoft(m: Made, publisher: Publisher, ms: NonNullable<Publisher["microsoft"]>, icon: (path: string) => Uint8Array): Files {
  const { name, title, version, description } = m.about;
  const instructions = m.skills.map((skill) => skill.body).join("\n");
  if (instructions.length > INSTRUCTIONS_MAX) throw new Error(`the skills are ${String(instructions.length)} characters, and an agent's instructions can be ${String(INSTRUCTIONS_MAX)}`);
  return {
    "manifest.json": json({
      $schema: `${MICROSOFT_SCHEMAS}/teams/v1.30/MicrosoftTeams.schema.json`,
      manifestVersion: "1.30",
      version,
      id: ms.app_id,
      developer: { name: publisher.publisher, websiteUrl: publisher.website, privacyUrl: publisher.privacy_url, termsOfUseUrl: publisher.terms_url },
      name: { short: title, full: title },
      description: { short: "Take tasks from todospace, and report on them", full: description },
      icons: { color: "color.png", outline: "outline.png" },
      accentColor: ms.accent_color,
      copilotAgents: { declarativeAgents: [{ id: name, file: "declarativeAgent.json" }] },
      validDomains: [new URL(m.mcp).host],
    }),
    "declarativeAgent.json": json({ $schema: `${MICROSOFT_SCHEMAS}/copilot/declarative-agent/v1.9/schema.json`, version: "v1.9", name: title, description, instructions, actions: [{ id: name, file: "ai-plugin.json" }] }),
    "ai-plugin.json": json({
      $schema: `${MICROSOFT_SCHEMAS}/copilot/plugin/v2.4/schema.json`,
      schema_version: "v2.4",
      name_for_human: title,
      namespace: name,
      description_for_human: description,
      legal_info_url: publisher.terms_url,
      privacy_policy_url: publisher.privacy_url,
      functions: [],
      runtimes: [{ type: "RemoteMCPServer", auth: { type: "OAuthPluginVault", reference_id: ms.oauth_reference_id }, spec: { url: m.mcp }, run_for_functions: ["*"] }],
    }),
    "color.png": icon(ms.color_icon),
    "outline.png": icon(ms.outline_icon),
  };
}

function readPublisher(file: string): Publisher {
  let given: unknown;
  try {
    given = parseJsonc(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`can't read ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const { value, problems } = validate(PUBLISHER, given);
  if (problems.length > 0) throw new Error(`${file} does not say who publishes the plugin: ${problemsText(problems)}`);
  return value;
}

/** Plain HTTP and a name for a credential are for local mode, on this computer. */
function addressOf(url: string, as: string | undefined): string {
  if (!URL.canParse(url)) throw new BadFlags(`--url is not an address: ${url}`);
  const { hostname, href } = new URL(url);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  if (!isHttps(href) && !(local && href.startsWith("http://"))) throw new BadFlags("--url must be https, but for local mode on this computer");
  if (as !== undefined && !local) throw new BadFlags("--as is for local mode, on this computer");
  return new URL(DISCOVERY_PATHS.mcp.slice(1), href.endsWith("/") ? href : `${href}/`).href;
}

export function pluginCommand(argv: readonly string[], io: Io): number {
  const { flags, positional, command } = parseFlags(argv);
  const stray = [...flags.keys()].find((f) => !FLAGS.includes(f));
  if (stray !== undefined) throw new BadFlags(`plugin has no --${flagName(stray)}: see todospace help plugin`);
  if (positional.length > 0 || command.length > 0) throw new BadFlags("plugin takes only flags: see todospace help plugin");
  const url = textFlag(flags, CONNECTION.url) ?? io.env?.[ENV.url];
  if (!url) throw new BadFlags(`Set ${ENV.url}, or pass --url, to say which instance the plugin is for`);
  const as = textFlag(flags, CONNECTION.as);
  const file = textFlag(flags, "publisher");
  const out = resolve(textFlag(flags, "out") ?? DEFAULT_OUT);

  const { value: about, problems } = validate(ABOUT, parseJsonc(read("plugin.json")));
  if (problems.length > 0) throw new Error(`plugin/plugin.json: ${problemsText(problems)}`);
  const publisher = file === undefined ? null : readPublisher(file);
  const made: Made = { about, skills: readdirSync(join(SOURCE, "skills")).sort().map(readSkill), mcp: addressOf(url, as), publisher };
  const files: Files = {
    ...under("claude", claude(made, as)),
    ...under("openai", openai(made)),
    ...under("google", google(made)),
    ...(file !== undefined && publisher?.microsoft ? under("microsoft", microsoft(made, publisher, publisher.microsoft, (path) => readFileSync(resolve(dirname(file), path)))) : {}),
    // So that the folder, published as it is, is somewhere Claude Code can install from.
    ".claude-plugin/marketplace.json": json({ name: about.name, description: about.description, owner: { name: publisher?.publisher ?? about.name }, plugins: [{ name: about.name, source: "./claude", description: about.description }] }),
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), content);
  }
  io.out(out);
  return 0;
}
