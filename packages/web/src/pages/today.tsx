import { useCallback, useEffect, useState, type ReactNode } from "react";
import { get } from "../api";
import { sendToChiefBot } from "../explain-run";
import { usePolling } from "../polling";
import { previewText } from "../reading";
import { RunButton } from "../start-run";
import { AsyncButton, ErrorBox, Status, useDraft } from "../ui";
import { nextText } from "../when-picker";
import { Card } from "../components/ui/card";
import { Textarea } from "../components/ui/textarea";

interface Named { name: string; description?: string | null }

/** Workflows a sentence seems to be about: matched on this page, without asking an agent. */
export function matchWorkflows<T extends Named>(sentence: string, workflows: T[]): T[] {
  const words = sentence.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !/^(run|start|the|for|and|with|this|that|please|my|me)$/.test(w));
  if (!words.length) return [];
  const score = (w: T) => words.reduce((n, x) => n + (w.name.toLowerCase().includes(x) ? 3 : (w.description ?? "").toLowerCase().includes(x) ? 1 : 0), 0);
  return workflows.map((w) => ({ w, n: score(w) })).filter((x) => x.n >= Math.min(3, words.length)).sort((a, b) => b.n - a.n).slice(0, 3).map((x) => x.w);
}

/** An error without the part that says where in Chief it was caught; the run's page has all of it. */
const reason = (text: string) => text.replace(/^node "[^"]*":\s*/, "").replace(/^agent reported an error(\s*\([a-z_]+\))?:\s*/, "").trim() || text;

const ago = (iso: string) => {
  const d = new Date(iso), today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString([], today ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
};

function Section({ title, testid, children }: { title: string; testid: string; children: ReactNode }) {
  return (
    <section data-testid={testid} className="mb-6">
      <h2 className="mb-2 text-sm font-semibold text-slate-700">{title}</h2>
      {children}
    </section>
  );
}
const ROW = "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 px-3 py-2.5 text-sm last:border-b-0";

/** The first page (25.1): say what you want, and see what waits, what is ready and what comes next. */
export function Today() {
  const [d, setD] = useState<any | null>(null);
  const [all, setAll] = useState<Named[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [text, setText, clearText] = useDraft("today:ask", "");
  const load = useCallback(() => get("/api/today").then((v) => { setD(v); setError(null); }).catch((e) => setError(e.message)), []);
  usePolling(load, 5000, [load]);
  useEffect(() => { get("/api/workflows").then(setAll).catch(() => {}); }, []);

  const ask = () => {
    if (!text.trim()) return;
    sendToChiefBot(text);
    clearText();
  };
  const matches = matchWorkflows(text, all);
  const quiet = d && !d.needs.length && !d.running.length && !d.ready.length && !d.coming.length;

  return (
    <div className="page-width py-6" data-testid="page-column">
      <h1 className="mb-3 text-xl font-semibold">Today</h1>
      <Card className="mb-6 p-3">
        <Textarea data-testid="today-ask" aria-label="What do you want done?" autoFocus rows={2} className="block w-full resize-none text-base"
          placeholder="What do you want done? Say it in your own words" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(); } }} />
        {matches.length > 0 && (
          <ul data-testid="today-matches" className="mt-2 rounded border border-slate-200">
            {matches.map((w) => (
              <li key={w.name} data-testid={`today-match-${w.name}`} className={ROW}>
                <span className="min-w-0 flex-1"><b className="font-medium">{w.name}</b>{w.description && <span className="block truncate text-xs text-slate-500">{w.description}</span>}</span>
                <RunButton workflow={w.name} testid={`today-match-run-${w.name}`} />
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-xs text-slate-500">Chief bot finds the workflow, or puts one together. Nothing runs until you press Start.</span>
          <AsyncButton data-testid="today-ask-send" variant="default" disabled={!text.trim()} onClick={ask}>Ask</AsyncButton>
        </div>
      </Card>
      <ErrorBox error={error} />
      {!d && !error && <p className="text-sm text-slate-500">Loading…</p>}

      {d?.needs.length > 0 && (
        <Section title="Needs you" testid="today-needs">
          <Card className="p-0">
            {d.needs.map((n: any) => (
              <a key={`${n.kind}-${n.gate_id ?? n.run_id}`} href={`#/runs/${n.run_id}/full`} data-testid={`today-${n.kind}-${n.run_id}`} className={`${ROW} hover:bg-slate-50`}>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{n.workflow}</span>
                  <span className="line-clamp-2 text-slate-600 [overflow-wrap:anywhere]">{n.kind === "failed" ? reason(n.text) : n.text}</span>
                </span>
                {n.kind === "failed" && <Status value="failed" />}
                <span className="text-primary underline">{n.kind === "failed" ? "See why" : "Answer"}</span>
              </a>
            ))}
          </Card>
        </Section>
      )}

      {d?.running.length > 0 && (
        <Section title="Running now" testid="today-running">
          <Card className="p-0">
            {d.running.map((r: any) => (
              <a key={r.run_id} href={`#/runs/${r.run_id}/full`} data-testid={`today-running-${r.run_id}`} className={`${ROW} hover:bg-slate-50`}>
                <span className="font-medium">{r.workflow}</span>
                <span className="min-w-0 flex-1 truncate text-slate-600">{r.step ? `at ${r.step}` : "about to start"}</span>
                <span className="text-xs text-slate-500">since {ago(r.since)}</span>
              </a>
            ))}
          </Card>
        </Section>
      )}

      {d?.ready.length > 0 && (
        <Section title="Ready to read" testid="today-ready">
          <div className="space-y-3">
            {d.ready.map((r: any) => (
              <Card key={r.run_id} data-testid={`today-ready-${r.run_id}`} className="p-3">
                <div className="mb-1 flex flex-wrap items-baseline gap-x-3 text-sm">
                  <span className="font-medium">{r.workflow}</span>
                  <span className="text-xs text-slate-500">{ago(r.finished_at)}</span>
                  <a className="ml-auto text-primary underline" href={`#/runs/${r.run_id}/full`} aria-label={`Read the result of ${r.workflow}`}>Read it</a>
                </div>
                <p className="line-clamp-5 whitespace-pre-line text-sm text-slate-700 [overflow-wrap:anywhere]">{r.output == null ? "Finished. Open it to read the result." : previewText(r.output).replace(/\n{2,}/g, "\n")}</p>
              </Card>
            ))}
          </div>
        </Section>
      )}

      {d?.coming.length > 0 && (
        <Section title="Coming up" testid="today-coming">
          <Card className="p-0">
            {d.coming.map((s: any) => (
              <div key={s.schedule_id} data-testid={`today-coming-${s.schedule_id}`} className={ROW}>
                <a className="min-w-0 flex-1 font-medium hover:underline" href={`#/workflows/${encodeURIComponent(s.workflow)}`}>{s.workflow}</a>
                <span className="text-slate-600">{nextText(s.next_run_at)}</span>
              </div>
            ))}
          </Card>
        </Section>
      )}

      {quiet && d.workflows.length > 0 && <p data-testid="today-quiet" className="mb-6 text-sm text-slate-600">Nothing is waiting for you.</p>}
      {d?.workflows.length > 0 && (
        <Section title="Your workflows" testid="today-workflows">
          <Card className="p-0">
            {d.workflows.map((w: any) => (
              <div key={w.name} data-testid={`today-workflow-${w.name}`} className={ROW}>
                <span className="min-w-0 flex-1">
                  <a className="font-medium hover:underline" href={`#/workflows/${encodeURIComponent(w.name)}`}>{w.name}</a>
                  {w.description && <span className="line-clamp-1 text-xs text-slate-500">{w.description}</span>}
                </span>
                <RunButton workflow={w.name} testid={`today-run-${w.name}`} />
              </div>
            ))}
          </Card>
          <a className="mt-2 inline-block text-sm text-primary underline" href="#/workflows">All workflows</a>
        </Section>
      )}
      {d && !d.workflows.length && quiet && <p data-testid="today-empty" className="text-sm text-slate-600">You have no workflows yet, and you do not need one to begin: say above what you want done. If the result is good, you can keep it and run it again.</p>}
    </div>
  );
}
