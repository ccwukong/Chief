#!/usr/bin/env node
/**
 * Stand-in for the Grok Build CLI: `version`, `models`, and `--output-format streaming-json … -p "<prompt>"`
 * with one type-tagged event per line (text, usage, end; error on failure). The prompt is the value of `-p`.
 */
import { scripted } from "./fake-agent-core.ts";
import { exitAfterFlush } from "./node-compat.ts";

const argv = process.argv.slice(2);
const emit = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

if (argv[0] === "version" || argv.includes("--version")) { console.log("grok 1.4.2"); await exitAfterFlush(0); }
if (argv[0] === "models") { console.log("Available models\n\n  grok-build - The default\n  grok-build-fast\n  grok-code-1 - Older\n\nTip: use --model to pick one"); await exitAfterFlush(0); }
if (!argv.includes("-p") || flag("--output-format") !== "streaming-json") { console.error("fake-grok: only -p --output-format streaming-json is supported"); await exitAfterFlush(64); }

const prompt = flag("-p")!;
const model = flag("--model") ?? "grok-fake-1";
const s = scripted("grok-build", argv.filter((a, i) => a !== "-p" && argv[i - 1] !== "-p"), prompt, flag("--resume"));

// The session is named before any work is done. A step that is paused mid-work can only be resumed in the same chat if
// chief already knows that id — and whether the real CLI says it this early is one of the things not verified.
emit({ type: "session", sessionId: s.sessionId, model });
if (s.crash) { console.error("fake-grok: simulated crash"); s.logEnd("crash"); await exitAfterFlush(1); }
if (await s.sleep()) { s.logEnd("sigint"); await exitAfterFlush(130); }
if (s.turn.error) { emit({ type: "error", sessionId: s.sessionId, message: "simulated agent error" }); s.logEnd("error"); await exitAfterFlush(1); }
const text = s.text();
// Incremental, as the CLI streams it: the reply arrives in two pieces.
const cut = Math.ceil(text.length / 2);
emit({ type: "text", sessionId: s.sessionId, model, text: text.slice(0, cut) });
emit({ type: "text", sessionId: s.sessionId, text: text.slice(cut) });
emit({ type: "usage", sessionId: s.sessionId, usage: { inputTokens: s.turn.tokens?.in ?? 100, outputTokens: s.turn.tokens?.out ?? 20, costUsdTicks: 25_000_000 } });
emit({ type: "end", sessionId: s.sessionId, stopReason: "end_turn" });
s.logEnd("ok");
