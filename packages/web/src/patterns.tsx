import { useCallback, useState } from "react";
import { api, get } from "./api";
import { usePolling } from "./polling";
import { AsyncButton, ErrorBox, Spinner } from "./ui";

/**
 * What several runs say together (task 16.14), at the top of the Library.
 *
 * One run's takeaway is a thing learned once. This is what shows only across runs — an idea met again and again, a
 * step that keeps needing the same correction, a chore always left open — and the three things a person does with a
 * pattern: know it, change a workflow, or make a new one. Every item names its runs, because a pattern nobody can
 * check is an opinion.
 */
interface Patterns {
  patterns: null | {
    id: number; created_at: string; covers: number[] | null;
    body: null | {
      ideas: { idea: string; why: string; next: string; runs: number[] }[];
      improve: { workflow: string; step: string | null; change: string; because: string; runs: number[] }[];
      create: { name: string; what: string; because: string; runs: number[] }[];
    };
  };
  pending: boolean; error: string | null; fresh: number; takeaways: number;
}

const Runs = ({ runs }: { runs: number[] }) => (
  <span className="ml-1.5 whitespace-nowrap text-2xs text-slate-500">
    from {runs.map((r, i) => <span key={r}>{i ? ", " : ""}<a className="text-primary underline" href={`#/runs/${r}/full`}>run #{r}</a></span>)}
  </span>
);

export function PatternsCard() {
  const [v, setV] = useState<Patterns | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => get("/api/patterns").then(setV).catch((e) => setError(e.message)), []);
  usePolling(() => { void load(); }, v?.pending ? 1500 : 10_000, [load]);
  if (!v) return null;
  const b = v.patterns?.body;
  const enough = v.takeaways >= 2;
  const nothing = b && !b.ideas.length && !b.improve.length && !b.create.length;
  const read = () => api("POST", "/api/patterns").then(setV).catch((e) => setError(e.message));

  return (
    <section className="mb-5 rounded border border-primary/40 bg-surface p-4" data-testid="patterns" data-state={v.pending ? "pending" : b ? "ready" : "none"}>
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-slate-900">Across your runs</h2>
          <p className="mt-0.5 text-sm text-slate-700" data-testid="patterns-lead">
            {b
              ? `Read from ${v.patterns!.covers?.length ?? 0} runs on ${new Date(v.patterns!.created_at).toLocaleDateString()}.${v.fresh ? ` ${v.fresh} newer ${v.fresh === 1 ? "run has" : "runs have"} not been read yet.` : ""}`
              : enough
                ? "Chief can read your takeaways side by side and say what they show together: ideas that keep coming back, changes they suggest to a workflow, and workflows worth making."
                : "When two or more runs have a takeaway, Chief can read them side by side: ideas that keep coming back, changes they suggest to a workflow, and workflows worth making."}
          </p>
        </div>
        {v.pending
          ? <span className="flex items-center gap-2 text-sm text-slate-600" data-testid="patterns-pending"><Spinner /> Reading your runs together…</span>
          : enough && <AsyncButton variant={b && !v.fresh ? "outline" : "default"} size="sm" data-testid="patterns-read" onClick={read}>{b ? "Read again" : "Find the patterns"}</AsyncButton>}
      </header>
      <ErrorBox error={error ?? (v.error ? `The last reading failed: ${v.error}` : null)} testid="patterns-error" />

      {nothing && <p className="mt-3 text-sm text-slate-600" data-testid="patterns-nothing">Nothing recurs yet: these runs are too few or too different to say anything together. That is an answer too.</p>}

      {b && b.ideas.length > 0 && (
        <div className="mt-4" data-testid="patterns-ideas">
          <h3 className="mb-1.5 text-2xs font-semibold uppercase tracking-wide text-slate-500">Ideas that keep coming back</h3>
          <ol className="space-y-2">
            {b.ideas.map((x, i) => (
              <li key={i} className="rounded border border-slate-200 bg-accent/40 p-3" data-testid={`patterns-idea-${i}`}>
                <p className="text-sm font-semibold text-slate-900">{x.idea}<Runs runs={x.runs} /></p>
                {x.why && <p className="mt-1 text-sm text-slate-700"><span className="font-medium text-slate-500">Why: </span>{x.why}</p>}
                {x.next && <p className="mt-1 text-sm text-slate-900"><span className="font-medium text-slate-500">Next time: </span>{x.next}</p>}
              </li>
            ))}
          </ol>
        </div>
      )}

      {b && b.improve.length > 0 && (
        <div className="mt-4" data-testid="patterns-improve">
          <h3 className="mb-1.5 text-2xs font-semibold uppercase tracking-wide text-slate-500">Workflows these runs say to change</h3>
          <ul className="space-y-2">
            {b.improve.map((x, i) => (
              <li key={i} className="rounded border border-slate-200 p-3" data-testid={`patterns-improve-${i}`}>
                <p className="text-sm">
                  <a className="font-semibold text-primary underline" href={`#/designer/${encodeURIComponent(x.workflow)}`} title={`Open ${x.workflow} in Design`}>{x.workflow}</a>
                  {x.step && <span className="text-slate-600"> · step {x.step}</span>}
                </p>
                <p className="mt-1 text-sm text-slate-900">{x.change}</p>
                {x.because && <p className="mt-1 text-sm text-slate-700"><span className="font-medium text-slate-500">Because: </span>{x.because}<Runs runs={x.runs} /></p>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {b && b.create.length > 0 && (
        <div className="mt-4" data-testid="patterns-create">
          <h3 className="mb-1.5 text-2xs font-semibold uppercase tracking-wide text-slate-500">Workflows worth making</h3>
          <ul className="space-y-2">
            {b.create.map((x, i) => (
              <li key={i} className="rounded border border-slate-200 p-3" data-testid={`patterns-create-${i}`}>
                <p className="mono text-sm font-semibold text-slate-900">{x.name}</p>
                <p className="mt-1 text-sm text-slate-900">{x.what}</p>
                {x.because && <p className="mt-1 text-sm text-slate-700"><span className="font-medium text-slate-500">Because: </span>{x.because}<Runs runs={x.runs} /></p>}
                <p className="mt-1 text-xs text-slate-600">To build it, open Chief bot in <a className="text-primary underline" href="#/designer">Workflows › Design</a> and describe it in these words.</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
