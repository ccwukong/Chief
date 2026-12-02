import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { runProcess, which } from "../util/proc.ts";
import { emptyUsage, slugServer, type AdapterInfo, type AgentAdapter, type AgentRequest, type AgentResult, type ModelChoice } from "./types.ts";

export const hermesHome = () => process.env.HERMES_HOME || join(homedir(), ".hermes");
export const hermesConfigPath = () => join(hermesHome(), "config.yaml");

/**
 * Hermes Agent one-shot (`hermes chat -q "<prompt>" --format stream-json`).
 * Written from the docs; NOT verified against a real CLI (docs/adapters/hermes.md).
 */
export class HermesAdapter implements AgentAdapter {
  readonly name = "hermes";
  private bin: string;
  constructor(bin: string = "hermes") { this.bin = bin; }

  async info(): Promise<AdapterInfo> {
    const path = existsSync(this.bin) ? this.bin : which(this.bin);
    if (!path) return { name: this.name, found: false, path: null, version: null, ok: false, note: "not installed" };
    const r = await runProcess({ argv: [path, "--version"], timeoutMs: 20_000 });
    const version = r.stdout.match(/(\d+\.\d+\.\d+)/)?.[1] ?? null;
    return { name: this.name, found: true, path, version, ok: !!version, note: version ? "adapter not verified against a real Hermes CLI" : "could not read the version" };
  }

  /** `mcp_servers:` in `~/.hermes/config.yaml` (or `$HERMES_HOME`), read from the file. */
  async discoverMcp() {
    const file = hermesConfigPath();
    if (!existsSync(file)) return [];
    const cfg = YAML.parse(readFileSync(file, "utf8")) as any;
    return Object.entries(cfg?.mcp_servers ?? {}).map(([cliName, def]: [string, any]) => ({
      name: slugServer(cliName),
      config: {
        cli_name: cliName,
        target: def?.url ?? [def?.command, ...(def?.args ?? [])].filter(Boolean).join(" "),
        status: def?.enabled === false || def?.disabled === true ? "disabled" : "configured",
        scope: "config",
        def,
      },
    }));
  }

  /** No documented model list (`hermes model` is an interactive wizard). */
  async listModels(): Promise<{ models: ModelChoice[]; note?: string }> {
    return { models: [], note: "Hermes has no model-list command (`hermes model` is interactive), so this step uses the CLI's own default model; leave the model empty or name one Hermes accepts" };
  }

  /** `--format stream-json` requires `-q` and implies quiet; `--resume` continues the exact session. */
  private flags(req: AgentRequest): string[] {
    const args = ["--format", "stream-json"];
    if (req.resumeSessionId) args.push("--resume", req.resumeSessionId);
    if (req.model) args.push("-m", req.model);
    // 18.11: a step with full autonomy gets Hermes's own bypass of its dangerous-command approvals.
    if (req.builtinTools === "agent" && req.autonomy !== "agent") args.push("--yolo");
    return args;
  }

  buildArgs(req: AgentRequest, prompt: string = req.prompt): string[] {
    return ["chat", "-q", prompt, ...this.flags(req)];
  }

  /** No per-run way to scope servers (`-t` enables toolsets, not servers), so scoping is by instruction. */
  scopeNote(req: AgentRequest): string {
    if (req.resumeSessionId || req.unrestricted) return "";
    const names = req.servers.map((s) => s.config?.cli_name ?? s.name);
    return names.length
      ? `\n\nYou may use only these MCP servers: ${names.join(", ")}. Do not call tools of any other MCP server.`
      : "\n\nDo not call any MCP server tools in this task.";
  }

  /**
   * Hermes cannot switch toolsets off per run (`-t` only enables), so `builtinTools` is not honoured: a step runs
   * with the installation's enabled toolsets. Documented limitation (docs/adapters/hermes.md).
   */
  async run(req: AgentRequest): Promise<AgentResult> {
    const prompt = req.prompt + this.scopeNote(req);
    const argv = [this.bin, ...this.buildArgs(req, prompt)];
    const logged = [this.bin, "chat", ...this.flags(req)];
    req.onEvent?.({ type: "sent", argv: logged, prompt });

    let sessionId: string | null = req.resumeSessionId ?? null;
    let result: any = null;
    let streamed = "";
    const usage = emptyUsage();
    usage.invocations = 1;
    usage.model = req.model;

    const r = await runProcess({
      argv, cwd: req.cwd, env: process.env as Record<string, string>, timeoutMs: req.timeoutMs,
      shouldStop: req.shouldStop, onSpawn: req.onSpawn,
      onStdoutLine: (line) => {
        let d: any;
        try { d = JSON.parse(line); } catch { return; }
        if (d.session_id) sessionId = String(d.session_id);
        if (d.type === "system" && d.subtype === "init") {
          usage.model = d.model ?? usage.model;
          req.onEvent?.({ type: "init", session_id: String(d.session_id ?? sessionId ?? ""), model: d.model });
        } else if (d.type === "text") {
          if (typeof d.text === "string" && d.text) {
            // A delta, not the reply.
            streamed += d.text;
            req.onEvent?.({ type: "text", text: d.text });
          }
        } else if (d.type === "tool_use") {
          req.onEvent?.({ type: "tool_use", name: String(d.name ?? "tool"), input: d.input });
        } else if (d.type === "tool_result") {
          req.onEvent?.({
            type: "tool_result",
            is_error: !!d.is_error,
            content: typeof d.output === "string" ? d.output : d.output === undefined ? undefined : JSON.stringify(d.output, null, 2),
          });
        } else if (d.type === "result") {
          result = d;
          if (d.session_id) sessionId = String(d.session_id);
          const t = d.tokens ?? {};
          usage.input_tokens = t.input ?? 0;
          usage.output_tokens = t.output ?? 0;
          usage.cache_read_tokens = t.cache_read ?? 0;
          usage.cache_write_tokens = t.cache_write ?? 0;
          req.onEvent?.({ type: "result", is_error: !!d.error || Number(d.exit_code ?? 0) !== 0, cost_usd: 0 });
        }
      },
    });

    const base = { sessionId, usage, argv: logged, stderr: r.stderr, denials: [] as string[] };
    if (r.stopped === "pause") return { ...base, text: "", error: null, interrupted: true, cancelled: false };
    if (r.stopped === "cancel") return { ...base, text: "", error: "cancelled", interrupted: false, cancelled: true };

    // The terminal `result` record is authoritative; the exit code covers a CLI that died before printing it.
    const code = result ? Number(result.exit_code ?? r.code ?? -1) : (r.code ?? -1);
    const failure = String(result?.error ?? "").trim();

    // 130 interrupted: the session is kept and chief can resume it.
    if (code === 130) return { ...base, text: "", error: null, interrupted: true, cancelled: false };

    let error: string | null = null;
    if (r.spawnError) error = `could not start ${this.bin}: ${r.spawnError}`;
    else if (r.timedOut) error = "agent timed out";
    // 75 (EX_TEMPFAIL): provider rate-limited, overloaded or out of quota.
    else if (code === 75) error = "Hermes could not complete the turn: the model provider was rate-limited, overloaded or out of quota (Hermes exit code 75). This is not the step's fault — retry this run.";
    else if (!result) error = `agent exited (code ${code}) without a result: ${r.stderr.trim().slice(0, 500) || "no output"}`;
    else if (code !== 0 || failure) error = `agent reported an error${code !== 0 ? ` (exit code ${code})` : ""}: ${(failure || r.stderr.trim() || "no error message given").slice(0, 500)}`;

    return { ...base, text: String(result?.text || streamed), error, interrupted: false, cancelled: false };
  }
}
