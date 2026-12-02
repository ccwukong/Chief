import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { answerGate } from "./engine/engine.ts";
import { commandHash } from "./engine/runners.ts";
import { chiefHome } from "./paths.ts";
import { resolveSandbox, sandboxed, sandboxStatus } from "./sandbox/sandbox.ts";
import type { Store } from "./store/store.ts";
import type { GateRow } from "./store/types.ts";
import { runProcess } from "./util/proc.ts";
import { parseDuration } from "./workflow/schema.ts";

/**
 * 20.2: an approve gate answered by named approvers somewhere else. Their answer is **checked, not read**: GitHub says
 * which login approved, or a fixed command prints who decided, and Chief accepts a decision only from a listed
 * approver. An LLM never decides whether someone approved. The gate can still be answered in Chief.
 */
export interface Routed { via: "github-review" | "command"; approvers: string[]; pr?: string; command?: string; sandbox?: any; every: string; next_at: string; approved: string[]; requested?: string }

const ghBin = () => process.env.CHIEF_GH_BIN || "gh";

/** `https://github.com/o/r/pull/7` → `o/r`, 7. */
export function parsePr(url: string): { repo: string; number: number } | null {
  const m = String(url).trim().match(/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/);
  return m ? { repo: m[1], number: Number(m[2]) } : null;
}

/** When the gate opens: GitHub is asked for the reviews, so the approvers are told. A failure is noted, not fatal. */
export async function requestReview(r: Routed): Promise<string> {
  if (r.via !== "github-review" || !r.pr) return "";
  const res = await runProcess({ argv: [ghBin(), "pr", "edit", r.pr, "--add-reviewer", r.approvers.join(",")], cwd: process.cwd(), env: process.env as Record<string, string>, timeoutMs: 60_000 });
  return res.code === 0 ? "review requested" : `could not request the review: ${(res.spawnError ?? res.stderr).trim().slice(0, 300)}`;
}

/** One look: the decision found, if any. Each approver's latest review counts, from after the gate opened. */
export async function lookOnce(store: Store, gate: GateRow, r: Routed): Promise<{ decision?: "approve" | "reject"; by?: string; text?: string; approved: string[]; error?: string }> {
  const approved = new Set(r.approved ?? []);
  const notes: string[] = [];
  if (r.via === "github-review") {
    const pr = parsePr(r.pr ?? "");
    if (!pr) return { approved: [...approved], error: `"${r.pr}" is not a GitHub pull request link` };
    const res = await runProcess({ argv: [ghBin(), "api", `repos/${pr.repo}/pulls/${pr.number}/reviews`, "--paginate"], cwd: process.cwd(), env: process.env as Record<string, string>, timeoutMs: 60_000 });
    if (res.code !== 0) return { approved: [...approved], error: `gh could not read the reviews: ${(res.spawnError ?? res.stderr).trim().slice(0, 300)}` };
    let reviews: any[];
    try { reviews = JSON.parse(res.stdout); } catch { return { approved: [...approved], error: "gh did not return a list of reviews" }; }
    const since = Date.parse(gate.created_at);
    for (const who of r.approvers) {
      const theirs = reviews.filter((v) => String(v?.user?.login ?? "").toLowerCase() === who.toLowerCase() && Date.parse(v?.submitted_at ?? "") >= since - 1000 && v?.state !== "COMMENTED" && v?.state !== "PENDING");
      const latest = theirs.at(-1);
      if (latest?.state === "CHANGES_REQUESTED") return { decision: "reject", by: who, text: String(latest.body ?? ""), approved: [...approved] };
      if (latest?.state === "APPROVED") { approved.add(who); if (latest.body) notes.push(`${who}: ${latest.body}`); }
    }
  } else {
    const run = store.getRun(gate.run_id)!;
    const wf = store.getWorkflow(run.workflow_id);
    const sb = sandboxStatus();
    if (!sb.available) return { approved: [...approved], error: `the command runs in the script sandbox, which is not available: ${sb.reason}` };
    const { errors, resolved } = resolveSandbox(r.sandbox, run.worktree?.dir ?? run.base_dir ?? process.cwd());
    if (errors.length) return { approved: [...approved], error: `sandbox: ${errors.join("; ")}` };
    const widened = !!(r.sandbox?.network || r.sandbox?.write?.length || r.sandbox?.env?.length);
    if (widened && store.getApproval(run.workflow_id, `${gate.node_id}#approver`) !== commandHash(r.command!, r.sandbox, resolved.cwd)) {
      return { approved: [...approved], error: `the approver command widens the sandbox and is not approved; run \`chief workflow approve ${wf?.name ?? ""}\`` };
    }
    const scratch = join(chiefHome(), "runs", String(gate.run_id), `gate-${gate.id}`);
    mkdirSync(scratch, { recursive: true });
    const { argv, env } = sandboxed(["/bin/sh", "-c", r.command!], resolved, scratch);
    const stdin = JSON.stringify({ gate: { id: gate.id, message: gate.payload?.message ?? "", value: gate.payload?.value ?? null, opened_at: gate.created_at }, approvers: r.approvers });
    const res = await runProcess({ argv, cwd: resolved.cwd, env, stdin, timeoutMs: 2 * 60_000, maxOutputBytes: 1024 * 1024 });
    if (res.code !== 0) return { approved: [...approved], error: `the approver command exited with code ${res.code}: ${(res.spawnError ?? res.stderr).trim().slice(-300)}` };
    let said: any;
    try { said = JSON.parse(res.stdout || "{}"); } catch { return { approved: [...approved], error: "the approver command must print {\"decision\": \"approve\" | \"reject\" | \"pending\", \"by\": …}" }; }
    for (const d of Array.isArray(said) ? said : [said]) {
      const who = r.approvers.find((a) => a.toLowerCase() === String(d?.by ?? "").toLowerCase());
      if (!who) continue; // a decision from anyone else is not an answer
      if (d.decision === "reject") return { decision: "reject", by: who, text: String(d.text ?? ""), approved: [...approved] };
      if (d.decision === "approve") { approved.add(who); if (d.text) notes.push(r.approvers.length > 1 ? `${who}: ${d.text}` : String(d.text)); }
    }
  }
  const all = r.approvers.every((a) => approved.has(a));
  return all ? { decision: "approve", by: r.approvers.join(", "), ...(notes.length ? { text: notes.join("\n") } : {}), approved: [...approved] } : { approved: [...approved] };
}

/** Check a routed gate now: answer it when its approvers have decided, otherwise set the next look. */
export async function checkRouted(store: Store, gateId: number): Promise<{ answered: boolean; drive: boolean; error?: string; approved: string[] }> {
  const gate = store.getGate(gateId);
  if (!gate || gate.status !== "waiting" || !gate.payload?.routed) return { answered: false, drive: false, approved: [] };
  const r: Routed = gate.payload.routed;
  const seen = await lookOnce(store, gate, r);
  const next = new Date(Date.now() + parseDuration(r.every, 5 * 60_000)).toISOString();
  store.setGatePayload(gate.id, { ...gate.payload, routed: { ...r, approved: seen.approved, next_at: next, ...(seen.error ? { error: seen.error } : { error: undefined }) } });
  if (!seen.decision) return { answered: false, drive: false, error: seen.error, approved: seen.approved };
  const { drive } = answerGate(store, gate.id, { decision: seen.decision, ...(seen.text ? { text: seen.text } : {}), by: seen.by, via: r.via });
  return { answered: true, drive, approved: seen.approved };
}
