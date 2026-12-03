import type { Store } from "../store/store.ts";
import { which } from "../util/proc.ts";
import { AntigravityAdapter } from "./antigravity.ts";
import { ClaudeCodeAdapter } from "./claude-code.ts";
import { CodexAdapter } from "./codex.ts";
import { GrokBuildAdapter } from "./grok-build.ts";
import { OpenCodeAdapter } from "./opencode.ts";
import type { AgentAdapter } from "./types.ts";

export const ADAPTER_NAMES = ["claude-code", "codex", "grok-build", "antigravity", "opencode"] as const;

const ENV_BIN: Record<string, string> = { "claude-code": "CHIEF_CLAUDE_BIN", codex: "CHIEF_CODEX_BIN", "grok-build": "CHIEF_GROK_BIN", antigravity: "CHIEF_ANTIGRAVITY_BIN", opencode: "CHIEF_OPENCODE_BIN" };
const DEFAULT_BIN: Record<string, string> = { "claude-code": "claude", codex: "codex", "grok-build": "grok", antigravity: "agy", opencode: "opencode" };

/** CLI path for an adapter: the `<adapter>.path` setting, then the env override, then PATH. */
export function adapterBin(store: Store, name: string): string {
  return store.getSetting<string | null>(`${name}.path`, null) || process.env[ENV_BIN[name]] || DEFAULT_BIN[name];
}

/**
 * The first words the MCP command box accepts for this CLI (it is not a general command runner). When a path is
 * configured, the default name is not accepted, so chief never picks up another copy from PATH.
 */
export function adapterPrograms(store: Store, name: string): string[] {
  const bin = adapterBin(store, name);
  const bare = bin.split("/").pop() ?? bin;
  const resolved = which(bin);
  return [...new Set([bin, bare, resolved].filter((v): v is string => !!v))];
}

/** Whether the program came from a `CHIEF_*_BIN` env var; detection must not write such a value into settings (15.19). */
export function adapterFromEnv(name: string): boolean {
  return !!process.env[ENV_BIN[name]];
}

export function getAdapter(store: Store, name: string): AgentAdapter {
  if (name === "claude-code") return new ClaudeCodeAdapter(adapterBin(store, name), { userSettings: store.getSetting<boolean>("claude-code.user-settings", true) !== false });
  return getAdapterByBin(name, adapterBin(store, name));
}

/** The adapter for a program known by path or name, without asking the settings (detection uses it). */
export function getAdapterByBin(name: string, bin: string): AgentAdapter {
  switch (name) {
    case "claude-code": return new ClaudeCodeAdapter(bin);
    case "codex": return new CodexAdapter(bin);
    case "grok-build": return new GrokBuildAdapter(bin);
    case "antigravity": return new AntigravityAdapter(bin);
    case "opencode": return new OpenCodeAdapter(bin);
    default: throw new Error(unknownAdapter(name));
  }
}

export function availableAdapters(): string[] { return [...ADAPTER_NAMES]; }

/** Renamed adapters, so an old name is told the new one (15.137). */
const RENAMED: Record<string, string> = { cursor: "grok-build" };

/** Adapters Chief once had: a workflow that still names one is told so, not just "unknown". */
const REMOVED: Record<string, string> = { hermes: "Chief no longer supports Hermes (removed in 0.7.0): set `agent:` to another agent CLI" };

export function unknownAdapter(name: string): string {
  if (REMOVED[name]) return `${REMOVED[name]} (available: ${ADAPTER_NAMES.join(", ")})`;
  const now = RENAMED[name];
  return `unknown agent adapter "${name}" (${now ? `it is now "${now}"; ` : ""}available: ${ADAPTER_NAMES.join(", ")})`;
}

/** Statuses in which the agent CLI cannot use a server. `pending` (still connecting) is fine. */
const UNAVAILABLE: Record<string, string> = { "needs-auth": "it needs authentication", failed: "the connection failed", disabled: "it is disabled" };

/**
 * Resolve a node's `mcp:` names against what its CLI reports for the folder: the short name (`slack`), a unique
 * prefix (`github` → `github-custom`) or the CLI's own name. `names` undefined = unrestricted: every connected server.
 */
export function resolveServers(store: Store, adapter: string, names: string[] | undefined, folder: string) {
  const all = store.mcpServers(adapter, folder);
  if (names === undefined) {
    return { servers: all.filter((s) => !UNAVAILABLE[s.config?.status]), all, errors: [] as string[], unknown: [] as string[], unavailable: [] as string[], unrestricted: true };
  }
  const errors: string[] = [];
  const unknown: string[] = [];
  const unavailable: string[] = [];
  const servers = names.flatMap((n) => {
    const hit = all.find((s) => s.name === n) ?? all.find((s) => s.config?.cli_name === n);
    const pre = hit ? [hit] : all.filter((s) => s.name.startsWith(n + "-"));
    if (pre.length === 1) {
      const why = UNAVAILABLE[pre[0].config?.status];
      if (why) {
        unavailable.push(n);
        errors.push(`${adapter} is not connected to MCP server "${pre[0].config?.cli_name ?? pre[0].name}": ${why}${pre[0].config?.detail ? ` (${pre[0].config.detail})` : ""}`);
      }
      return [pre[0]];
    }
    if (pre.length > 1) errors.push(`MCP server "${n}" is ambiguous for ${adapter} (${pre.map((s) => s.name).join(", ")})`);
    else {
      unknown.push(n);
      errors.push(`${adapter} has no MCP server named "${n}"${all.length ? ` (it has: ${all.map((s) => s.name).join(", ")})` : " (it reports no MCP servers)"}`);
    }
    return [];
  });
  return { servers, all, errors, unknown, unavailable, unrestricted: false };
}
