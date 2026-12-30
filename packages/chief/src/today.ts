import type { Store } from "./store/store.ts";
import type { RunRow } from "./store/types.ts";
import { describeCron, minuteKey, nextRun } from "./util/cron.ts";
import { describeInputs } from "./workflow/inputs.ts";

/** Today (25.1): what waits for the person, what is ready to read, what comes next. Read from the record; stores nothing. */
export interface Today {
  needs: ({ kind: "question"; run_id: number; gate_id: number; workflow: string; step: string | null; text: string; since: string }
    | { kind: "failed"; run_id: number; workflow: string; text: string; since: string })[];
  running: { run_id: number; workflow: string; step: string | null; since: string }[];
  ready: { run_id: number; workflow: string; output: unknown; finished_at: string; kept: boolean }[];
  coming: { schedule_id: number; workflow: string; when: string; next_run_at: string }[];
  workflows: { name: string; description: string | null; asks: number; last_run: { id: number; status: string } | null }[];
}

const DAY = 24 * 60 * 60_000;
/** How far back a failure still needs the person, and a result is still news. */
const FAILED_DAYS = 7, READY_DAYS = 3;
const SHOWN = { ready: 6, coming: 5, workflows: 6 };
/** A result larger than this is cut: the page shows its first lines and links to the run. */
const OUTPUT_CHARS = 4000;

/**
 * A run's result: the latest output of each top-level step nothing follows. A run that ends on a question has the work
 * before it as its result, not the answer that was given. The same rule as the run page.
 */
export function runResults(store: Store, run: RunRow): { node_id: string; output: unknown }[] {
  const def = run.definition ?? {};
  const edges: any[] = def.edges ?? [];
  const followed = new Set(edges.map((e) => e?.from));
  const done = store.nodeRuns(run.id).filter((n) => n.parent_node_run_id == null && n.phase === "forward" && n.status === "completed" && n.output != null);
  const nodes: any[] = def.nodes ?? [];
  const latest = (id: string) => done.findLast((r) => r.node_id === id);
  const work = (id: string, seen: Set<string>): string[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    if (nodes.find((n) => n.id === id)?.type !== "gate") return latest(id) ? [id] : [];
    return edges.filter((e) => e?.to === id).flatMap((e) => work(e.from, seen));
  };
  const seen = new Set<string>();
  const ids = nodes.filter((n) => !followed.has(n.id)).flatMap((n) => {
    const found = work(n.id, seen);
    return found.length || !latest(n.id) ? found : [n.id];
  });
  return ids.map((id) => ({ node_id: id, output: latest(id)!.output }));
}

const short = (v: unknown): unknown => {
  const text = typeof v === "string" ? v : JSON.stringify(v);
  return text.length > OUTPUT_CHARS ? (typeof v === "string" ? text.slice(0, OUTPUT_CHARS) : null) : v;
};

export function today(store: Store, at: Date = new Date()): Today {
  const within = (iso: string | null, days: number) => !!iso && at.getTime() - new Date(iso).getTime() < days * DAY;
  const all = new Map(store.listWorkflows().map((w) => [w.id, w]));
  const live = [...all.values()].filter((w) => !w.archived_at);
  const nameOf = (run: RunRow | null) => (run ? all.get(run.workflow_id)?.name ?? "" : "");

  // A wait step and a time window are parked on the clock, not on a person (17.1, 20.3).
  const questions: Today["needs"] = store.gates({ status: "waiting" }).filter((g) => g.reason !== "wait" && g.reason !== "window").map((g) => {
    const run = store.getRun(g.run_id);
    return { kind: "question", run_id: g.run_id, gate_id: g.id, workflow: nameOf(run), step: g.node_id, text: String(g.payload?.message ?? g.payload?.title ?? "Waiting for your answer."), since: g.created_at };
  });

  const failed: Today["needs"] = [];
  const ready: Today["ready"] = [];
  // A run started by another run is that run's business, not a line of its own.
  const own = store.listRuns(300).filter((r) => r.caller_run_id == null);
  const newest = new Map<number, RunRow>(), newestDone = new Map<number, RunRow>();
  for (const r of own) {
    if (!newest.has(r.workflow_id)) newest.set(r.workflow_id, r);
    if (r.status === "completed" && !newestDone.has(r.workflow_id)) newestDone.set(r.workflow_id, r);
  }
  for (const r of newest.values()) {
    if (r.status === "failed" && within(r.finished_at ?? r.created_at, FAILED_DAYS)) failed.push({ kind: "failed", run_id: r.id, workflow: nameOf(r), text: r.error ?? "It stopped on an error.", since: r.finished_at ?? r.created_at });
  }
  for (const r of newestDone.values()) {
    if (ready.length >= SHOWN.ready || !within(r.finished_at, READY_DAYS)) continue;
    const results = runResults(store, r);
    ready.push({ run_id: r.id, workflow: nameOf(r), output: results.length ? short(results.length === 1 ? results[0].output : Object.fromEntries(results.map((x) => [x.node_id, x.output]))) : null, finished_at: r.finished_at!, kept: !all.get(r.workflow_id)?.archived_at });
  }

  const running = own.filter((r) => r.status === "running" || r.status === "pending").map((r) => {
    const step = store.nodeRuns(r.id).findLast((n) => n.parent_node_run_id == null && n.status === "running");
    return { run_id: r.id, workflow: nameOf(r), step: step?.node_id ?? null, since: r.started_at ?? r.created_at };
  });

  // `schedules()` leaves archived workflows out.
  const coming = store.schedules().filter((s) => s.enabled).flatMap((s) => {
    const next = nextRun(s.cron, at);
    return next ? [{ schedule_id: s.id, workflow: s.workflow_name, when: describeCron(s.cron), next_run_at: minuteKey(next) }] : [];
  }).sort((a, b) => a.next_run_at.localeCompare(b.next_run_at)).slice(0, SHOWN.coming);

  const rank = (w: { id: number }) => newest.get(w.id)?.id ?? 0;
  const workflows = [...live].sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name)).slice(0, SHOWN.workflows).map((w) => {
    const last = newest.get(w.id);
    return { name: w.name, description: w.definition.description ?? null, asks: describeInputs(w.definition).length, last_run: last ? { id: last.id, status: last.status } : null };
  });

  return { needs: [...questions, ...failed], running, ready, coming, workflows };
}
