import { getAdapter } from "./adapters/index.ts";
import type { McpWriteRequest } from "./adapters/types.ts";
import { EngineError } from "./engine/engine.ts";
import { quoteArgv } from "./mcp-run.ts";
import { fetchWorkflowText } from "./ops.ts";
import type { Store } from "./store/store.ts";

/**
 * 21.4: recommended MCP servers, from the templates repository's `mcp-presets.json` (read and cached like its
 * `index.json`, so the list changes without a Chief release). A preset is data — a command and arguments, or a URL, and
 * the values the person fills in. Chief still only runs a CLI's own `mcp add` (through `mcpWrite`, the same plan the
 * dry run shows); a CLI without one gets a snippet for its own configuration file. Chief never writes that file.
 */
export interface PresetValue {
  /** The environment variable, or the header's name. */
  name: string;
  label: string;
  kind: "env" | "header";
  secret: boolean;
  /** For a header: how the value is written, `{value}` standing for what the person typed (e.g. `Bearer {value}`). */
  format?: string;
  help?: string;
}
export interface Preset {
  id: string;
  name: string;
  description: string;
  homepage?: string;
  /** Something the person installs first, said in words (e.g. "uv (uvx)"). */
  requires?: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  values: PresetValue[];
}

const ID = /^[a-z0-9][a-z0-9-]*$/;
const base = () => (process.env.CHIEF_TEMPLATES_RAW || "https://raw.githubusercontent.com/ccwukong/chief-workflow-templates/main").replace(/\/+$/, "");
let cache: { at: number; base: string; list: Preset[] } | null = null;

/** Every field is checked: a preset reaches an argv. */
export function readPresets(text: string): Preset[] {
  let v: any;
  try { v = JSON.parse(text); } catch { throw new EngineError("the templates repository's mcp-presets.json is not valid JSON"); }
  const bad = (why: string) => new EngineError(`the templates repository's mcp-presets.json is not valid: ${why}`);
  if (!v || !Array.isArray(v.presets)) throw bad("it needs a `presets` list");
  const str = (x: unknown) => typeof x === "string" && x.trim().length > 0;
  return v.presets.map((p: any, i: number): Preset => {
    const at = `preset ${i + 1}${str(p?.id) ? ` (${p.id})` : ""}`;
    if (!str(p?.id) || !ID.test(p.id)) throw bad(`${at} needs an \`id\` in lower-case letters, digits and dashes`);
    if (!str(p.name) || !str(p.description)) throw bad(`${at} needs a \`name\` and a \`description\``);
    if (p.transport !== "stdio" && p.transport !== "http") throw bad(`${at}: \`transport\` is "stdio" or "http"`);
    if (p.transport === "stdio" && (!str(p.command) || (p.args !== undefined && !(Array.isArray(p.args) && p.args.every((a: unknown) => typeof a === "string"))))) throw bad(`${at}: a stdio server needs a \`command\`, and \`args\` is a list of text`);
    if (p.transport === "http" && !(str(p.url) && /^https:\/\//.test(p.url))) throw bad(`${at}: an http server needs an https \`url\``);
    if (!Array.isArray(p.values ?? [])) throw bad(`${at}: \`values\` is a list`);
    const values = (p.values ?? []).map((x: any): PresetValue => {
      if (!str(x?.name) || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(x.name) || !str(x.label) || (x.kind !== "env" && x.kind !== "header")) throw bad(`${at}: each value needs a \`name\`, a \`label\` and a \`kind\` ("env" or "header")`);
      if (x.format !== undefined && !(str(x.format) && x.format.includes("{value}"))) throw bad(`${at}: a value's \`format\` must contain {value}`);
      return { name: x.name, label: x.label, kind: x.kind, secret: x.secret !== false, ...(x.format ? { format: x.format } : {}), ...(str(x.help) ? { help: x.help } : {}) };
    });
    return { id: p.id, name: p.name, description: p.description, ...(str(p.homepage) ? { homepage: p.homepage } : {}), ...(str(p.requires) ? { requires: p.requires } : {}), transport: p.transport, ...(p.command ? { command: p.command } : {}), ...(p.args ? { args: p.args } : {}), ...(p.url ? { url: p.url } : {}), values };
  });
}

export async function listPresets(): Promise<Preset[]> {
  const b = base();
  if (cache && cache.base === b && Date.now() - cache.at < 5 * 60_000) return cache.list;
  let text: string;
  try { text = (await fetchWorkflowText(`${b}/mcp-presets.json`)).text; } catch (e: any) {
    if (/HTTP 404/.test(e?.message ?? "")) throw new EngineError("the templates repository has no mcp-presets.json yet");
    throw e;
  }
  const list = readPresets(text);
  cache = { at: Date.now(), base: b, list };
  return list;
}

export async function getPreset(id: string): Promise<Preset> {
  const p = (await listPresets()).find((x) => x.id === id);
  if (!p) throw new EngineError(`there is no MCP preset "${id}"`);
  return p;
}

const placeholder = (v: PresetValue) => `<your ${v.label}>`;
const written = (v: PresetValue, value: string) => (v.format ? v.format.replace("{value}", value) : value);

/** The request `mcpWrite` builds the argv from; `values` are what the person typed (a placeholder where none is given). */
export function presetRequest(p: Preset, name: string, values: Record<string, string>, cwd: string): McpWriteRequest {
  const val = (v: PresetValue) => written(v, values[v.name] ?? placeholder(v));
  return {
    action: "add", name, cwd, transport: p.transport,
    ...(p.transport === "stdio" ? { command: p.command, args: p.args ?? [] } : { url: p.url }),
    env: p.values.filter((v) => v.kind === "env").map((v) => `${v.name}=${val(v)}`),
    header: p.values.filter((v) => v.kind === "header").map((v) => `${v.name}: ${val(v)}`),
  };
}

const toml = (s: string) => JSON.stringify(s);
/** The configuration a CLI with no `mcp add` reads, with placeholders: the person pastes it into that CLI's own file. */
export function presetSnippet(adapter: string, p: Preset, name: string): string {
  const env = p.values.filter((v) => v.kind === "env"), headers = p.values.filter((v) => v.kind === "header");
  const val = (v: PresetValue) => written(v, placeholder(v));
  if (adapter === "hermes") {
    const lines = ["mcp_servers:", `  ${name}:`];
    if (p.transport === "stdio") lines.push(`    command: ${p.command}`, `    args: ${JSON.stringify(p.args ?? [])}`);
    else lines.push(`    url: ${p.url}`);
    if (env.length) lines.push("    env:", ...env.map((v) => `      ${v.name}: ${JSON.stringify(val(v))}`));
    if (headers.length) lines.push("    headers:", ...headers.map((v) => `      ${v.name}: ${JSON.stringify(val(v))}`));
    return lines.join("\n");
  }
  if (adapter === "opencode") {
    const entry = p.transport === "stdio"
      ? { type: "local", command: [p.command, ...(p.args ?? [])], ...(env.length ? { environment: Object.fromEntries(env.map((v) => [v.name, val(v)])) } : {}) }
      : { type: "remote", url: p.url, ...(headers.length ? { headers: Object.fromEntries(headers.map((v) => [v.name, val(v)])) } : {}) };
    return JSON.stringify({ mcp: { [name]: entry } }, null, 2);
  }
  // Codex and Grok Build: a `[mcp_servers.<name>]` table.
  const lines = [`[mcp_servers.${name}]`];
  if (p.transport === "stdio") lines.push(`command = ${toml(p.command!)}`, `args = [${(p.args ?? []).map(toml).join(", ")}]`);
  else lines.push(`url = ${toml(p.url!)}`);
  if (env.length) lines.push(`env = { ${env.map((v) => `${v.name} = ${toml(val(v))}`).join(", ")} }`);
  if (headers.length) lines.push(`http_headers = { ${headers.map((v) => `${toml(v.name)} = ${toml(val(v))}`).join(", ")} }`);
  return lines.join("\n");
}

/** One preset for one CLI: the exact command (with placeholders) when Chief can run it, else the snippet. */
export function presetFor(store: Store, adapterName: string, p: Preset, cwd: string) {
  const adapter = getAdapter(store, adapterName);
  if (!adapter) throw new EngineError(`unknown agent CLI "${adapterName}"`);
  if (adapter.mcpWrite) {
    const plan = adapter.mcpWrite(presetRequest(p, p.id, {}, cwd));
    return { ...p, adapter: adapterName, runnable: true as const, command: quoteArgv(plan.argv) };
  }
  return { ...p, adapter: adapterName, runnable: false as const, snippet: presetSnippet(adapterName, p, p.id) };
}
