import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { runProcess, which } from "../util/proc.ts";
import { type AdapterInfo, type AgentAdapter, type AgentRequest, type AgentResult, type ModelChoice, emptyUsage, slugServer } from "./types.ts";

function readToml(path: string): any {
  try { return parseToml(readFileSync(path, "utf8")); } catch { return null; }
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * Grok Build, xAI's agent CLI, in headless mode (`grok -p "<prompt>" --output-format streaming-json`).
 * It took the place of the Cursor adapter (task 15.137): the product Cursor's agent became.
 * Written from the published documentation; NOT verified against a real CLI (see docs/adapters/grok-build.md).
 */
export class GrokBuildAdapter implements AgentAdapter {
  readonly name = "grok-build";
  private bin: string;
  constructor(bin: string = "grok") { this.bin = bin; }

  // No `mcpAuth` and no `mcpWrite`: the documentation lists `grok mcp list|add|remove|doctor` and no
  // sign-in command, and the argument order of `add` is not written down precisely enough to run it for
  // someone. Settings shows the config file instead, as it does for Codex.

  async info(): Promise<AdapterInfo> {
    const path = existsSync(this.bin) ? this.bin : which(this.bin);
    if (!path) return { name: this.name, found: false, path: null, version: null, ok: false, note: "not installed" };
    // `grok version` is the documented command; the format of what it prints is not, so take the first word with a digit.
    const r = await runProcess({ argv: [path, "version"], timeoutMs: 20_000 });
    const version = r.stdout.trim().split(/\s+/).find((w) => /\d/.test(w))?.replace(/^v(?=\d)/, "") ?? null;
    return { name: this.name, found: true, path, version, ok: !!version, note: version ? "adapter not verified against a real Grok Build CLI" : "could not read the version" };
  }

  /**
   * Grok Build keeps MCP servers in `[mcp_servers.<name>]` tables of `~/.grok/config.toml` (`GROK_HOME`
   * moves the folder) and of `.grok/config.toml` in the project, which wins for a name both define.
   */
  async discoverMcp(cwd: string = process.cwd()) {
    const home = process.env.GROK_HOME || join(homedir(), ".grok");
    const defs: Record<string, any> = { ...(readToml(join(home, "config.toml"))?.mcp_servers ?? {}), ...(readToml(join(cwd, ".grok", "config.toml"))?.mcp_servers ?? {}) };
    return Object.entries(defs).map(([cliName, def]: [string, any]) => ({
      name: slugServer(cliName),
      config: { cli_name: cliName, target: def.url ?? [def.command, ...(def.args ?? [])].join(" "), status: def.enabled === false ? "disabled" : "configured", scope: "config", def },
    }));
  }

  /** `grok models` lists the account's models; the layout is not documented, so one id per line is read loosely. */
  async listModels(): Promise<{ models: ModelChoice[]; note?: string }> {
    const r = await runProcess({ argv: [this.bin, "models"], timeoutMs: 30_000, env: process.env as Record<string, string> });
    if (r.spawnError || r.code !== 0) return { models: [], note: `\`${this.bin} models\` failed: ${r.spawnError ?? (r.stderr.trim().slice(0, 200) || `exit code ${r.code}`)}` };
    const models: ModelChoice[] = [];
    for (const line of r.stdout.split("\n")) {
      // A model id, optionally after a bullet, optionally followed by a description.
      const m = line.match(/^\s*(?:[-*•]\s*)?([A-Za-z0-9][A-Za-z0-9._\/-]*)(?:\s+[-–—]?\s*(.*))?$/);
      if (!m || /^(available|models?|tip|usage)$/i.test(m[1])) continue;
      models.push({ value: m[1], label: m[1], description: m[2]?.trim() || undefined });
    }
    return { models };
  }

  buildArgs(req: AgentRequest): string[] {
    // --no-auto-update: a run must not stop to replace the program it is running.
    const args = ["--output-format", "streaming-json", "--no-auto-update", "--cwd", req.cwd];
    if (req.model) args.push("--model", req.model);
    if (req.resumeSessionId) args.push("--resume", req.resumeSessionId);
    // Without --always-approve, tool executions are not auto-approved in headless mode.
    if (req.builtinTools === "default" || Array.isArray(req.builtinTools)) args.push("--always-approve");
    return args;
  }

  /**
   * Grok Build has no per-invocation switch to hide a configured server, so scoping is by instruction:
   * the node is told which servers it may use. This is weaker than Claude Code, Codex and OpenCode.
   */
  scopeNote(req: AgentRequest): string {
    if (req.resumeSessionId || req.unrestricted) return "";
    const names = req.servers.map((s) => s.config?.cli_name ?? s.name);
    return names.length
      ? `\n\nYou may use only these MCP servers: ${names.join(", ")}. Do not call tools of any other MCP server.`
      : "\n\nDo not call any MCP server tools in this task.";
  }

  async run(req: AgentRequest): Promise<AgentResult> {
    // The prompt is the value of `-p`. It is one argv entry, never passed through a shell.
    const prompt = req.prompt + this.scopeNote(req);
    const argv = [this.bin, ...this.buildArgs(req), "-p", prompt.startsWith("-") ? " " + prompt : prompt];
    req.onEvent?.({ type: "sent", argv: argv.slice(0, -1), prompt });
    let sessionId: string | null = req.resumeSessionId ?? null;
    let announced = false;
    let ended: any = null;
    let failure: string | null = null;
    let text = "";
    const usage = emptyUsage();
    usage.invocations = 1;
    if (req.model) usage.model = req.model;

    const r = await runProcess({
      argv, cwd: req.cwd, env: process.env as Record<string, string>, timeoutMs: req.timeoutMs,
      shouldStop: req.shouldStop, onSpawn: req.onSpawn,
      onStdoutLine: (line) => {
        let d: any;
        try { d = JSON.parse(line); } catch { return; }
        if (!d || typeof d !== "object") return;
        // One type-tagged event per line. The documentation names the types and `sessionId`; the other
        // field names are read permissively, because they are not written down (docs/adapters/grok-build.md).
        const sid = d.sessionId ?? d.session_id;
        if (typeof sid === "string" && sid) sessionId = sid;
        if (typeof d.model === "string") usage.model = d.model;
        if (sessionId && !announced) { announced = true; req.onEvent?.({ type: "init", session_id: sessionId, model: usage.model }); }
        if (d.type === "text") {
          const piece = d.text ?? d.delta ?? d.content;
          if (typeof piece === "string" && piece) { text += piece; req.onEvent?.({ type: "text", text: piece }); }
        } else if (d.type === "tool_call") {
          req.onEvent?.({ type: "tool_use", name: String(d.name ?? d.toolName ?? d.title ?? "tool"), input: d.input ?? d.arguments });
        } else if (d.type === "usage") {
          const u = d.usage ?? d;
          usage.input_tokens = num(u.inputTokens ?? u.input_tokens);
          usage.output_tokens = num(u.outputTokens ?? u.output_tokens);
          usage.cache_read_tokens = num(u.cacheReadTokens ?? u.cachedInputTokens ?? u.cache_read_tokens);
          // Grok reports cost in ticks: 10^10 to the dollar.
          const ticks = u.costUsdTicks ?? d.cost?.costUsdTicks;
          if (typeof ticks === "number") usage.cost_usd = ticks / 1e10;
        } else if (d.type === "error") {
          failure = String(d.message ?? d.error?.message ?? d.error ?? "unknown error");
        } else if (d.type === "end") {
          ended = d;
          if (typeof d.text === "string" && d.text) text = d.text;
          req.onEvent?.({ type: "result", is_error: !!failure, cost_usd: usage.cost_usd });
        }
      },
    });

    // The log keeps the flags but not the prompt.
    const base = { sessionId, usage, argv: argv.slice(0, -1), stderr: r.stderr, denials: [] as string[] };
    if (r.stopped === "pause") return { ...base, text: "", error: null, interrupted: true, cancelled: false };
    if (r.stopped === "cancel") return { ...base, text: "", error: "cancelled", interrupted: false, cancelled: true };
    let error: string | null = null;
    if (r.spawnError) error = `could not start ${this.bin}: ${r.spawnError}`;
    else if (r.timedOut) error = "agent timed out";
    else if (failure) error = `agent reported an error: ${String(failure).slice(0, 500)}`;
    else if (!ended) error = `agent exited (code ${r.code}) without a result: ${r.stderr.trim().slice(0, 500) || "no output"}`;
    return { ...base, text, error, interrupted: false, cancelled: false };
  }
}
