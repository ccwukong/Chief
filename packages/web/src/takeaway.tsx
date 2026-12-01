import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { AsyncButton, ErrorBox, Spinner, TrashButton, go } from "./ui";
import { Button } from "./components/ui/button";
import { Textarea } from "./components/ui/textarea";

/**
 * A run's takeaway (tasks 16.10–16.12): the part of a run a person carries away, with their own note beside it.
 *
 * It is drawn the same on the run's own page and in the Library, because it is the same thing in both places. Every
 * point links to the step it came from: the takeaway is a reading of the run's record, and the record is one click
 * away — or is said to be gone, when the run was deleted and only what the person kept is left.
 */
export interface Takeaway {
  id: number; run_id: number; workflow_name: string; status: "pending" | "ready" | "failed";
  body: null | {
    outcome: string;
    points: { text: string; step?: string | null }[];
    decisions: { text: string; step?: string | null }[];
    remember: string[]; open: string[];
    learn?: { idea: string; why: string; here: string; next: string; step?: string | null }[];
    check?: { q: string; a: string }[];
    lessons: { text: string; step?: string | null }[];
    new_since_last: string[];
  };
  note: string; error: string | null; source_deleted_at: string | null; created_at: string; updated_at: string;
}

function Source({ t, step }: { t: Takeaway; step?: string | null }) {
  if (!step) return null;
  if (t.source_deleted_at) return <span className="ml-1.5 text-2xs text-slate-500">from {step}</span>;
  return <a className="ml-1.5 whitespace-nowrap text-2xs text-primary underline" href={`#/runs/${t.run_id}/full?step=${encodeURIComponent(step)}`} title={`Open what step “${step}” produced in run #${t.run_id}`}>from {step}</a>;
}

function Section({ title, testid, children }: { title: string; testid: string; children: React.ReactNode }) {
  return (
    <section className="mt-3" data-testid={testid}>
      <h4 className="mb-1 text-2xs font-semibold uppercase tracking-wide text-slate-500">{title}</h4>
      {children}
    </section>
  );
}

/** A question the person answers in their head before looking: recalling is what makes a thing stay. */
function Check({ q, a, testid }: { q: string; a: string; testid: string }) {
  const [shown, setShown] = useState(false);
  return (
    <li data-testid={testid}>
      <span>{q}</span>{" "}
      {shown
        ? <span className="mt-0.5 block text-slate-700" data-testid={`${testid}-answer`}>{a}</span>
        : <Button variant="link" size="sm" className="h-auto px-0 text-xs" data-testid={`${testid}-show`} onClick={() => setShown(true)}>Show the answer</Button>}
    </li>
  );
}

export function TakeawayCard({ t, onChanged, showRun = false, onRemoved }: { t: Takeaway; onChanged: () => void; showRun?: boolean; onRemoved?: () => void }) {
  const [note, setNote] = useState(t.note);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<Record<number, string>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typed = useRef(false);
  // The note saves itself a moment after the typing stops (there are no Save buttons), and what is being typed is never
  // replaced by an older copy arriving from the server.
  useEffect(() => { if (!typed.current) setNote(t.note); }, [t.note]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const onNote = (v: string) => {
    typed.current = true;
    setNote(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      api("PATCH", `/api/takeaways/${t.id}`, { note: v }).then(() => { typed.current = false; setError(null); }).catch((e) => setError(e.message));
    }, 500);
  };
  const regenerate = () => api("POST", `/api/runs/${t.run_id}/takeaway`).then(onChanged).catch((e) => setError(e.message));
  const apply = (i: number) => api("POST", `/api/takeaways/${t.id}/apply-lesson`, { index: i })
    .then((r) => setApplied((a) => ({ ...a, [i]: r.workflow })))
    .catch((e) => setError(e.message));
  const b = t.body;
  const gone = !!t.source_deleted_at;

  return (
    <article className="rounded border border-slate-300 bg-surface p-4" data-testid={`takeaway-${t.run_id}`} data-status={t.status}>
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {showRun && (
            <div className="mb-1 text-xs text-slate-600">
              <span className="font-medium text-slate-800">{t.workflow_name}</span>
              {" · "}
              {gone
                ? <span data-testid={`takeaway-source-gone-${t.run_id}`} title="The run was deleted. This is what was kept from it.">run #{t.run_id} (deleted)</span>
                : <a className="text-primary underline" href={`#/runs/${t.run_id}/full`}>run #{t.run_id}</a>}
              {" · "}{new Date(t.created_at).toLocaleDateString()}
            </div>
          )}
          {b && <p className="text-base font-semibold leading-snug text-slate-900" data-testid={`takeaway-outcome-${t.run_id}`}>{b.outcome}</p>}
          {t.status === "pending" && <p className="flex items-center gap-2 text-sm text-slate-600" data-testid={`takeaway-pending-${t.run_id}`}><Spinner /> Reading the run and writing what is worth keeping…</p>}
          {t.status === "failed" && <p className="text-sm text-slate-700" data-testid={`takeaway-failed-${t.run_id}`}>{b ? "It could not be rewritten; this is the earlier one. " : "The takeaway could not be written. "}<span className="text-slate-500">{t.error}</span></p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!gone && t.status !== "pending" && (
            <AsyncButton variant="outline" size="sm" data-testid={`takeaway-regenerate-${t.run_id}`} title="Read the run's record again and rewrite this. Your own note is kept" onClick={regenerate}>
              {b ? "Rewrite" : "Try again"}
            </AsyncButton>
          )}
          {onRemoved && <TrashButton testid={`takeaway-remove-${t.run_id}`} size="sm" label={`Remove the takeaway of run #${t.run_id}`} title="Remove this takeaway and your note. The run itself is not touched"
            onClick={() => { void api("DELETE", `/api/takeaways/${t.id}`).then(onRemoved).catch((e) => setError(e.message)); }} />}
        </div>
      </header>
      <ErrorBox error={error} testid={`takeaway-error-${t.run_id}`} />

      {b && (
        <>
          {/* First, what to learn (16.13): the run's findings turned into ideas that outlive it. What happened comes
              after, because a person who has the idea can find the facts again and the reverse is not true. */}
          {(b.learn?.length ?? 0) > 0 && (
            <Section title="What to take from this" testid={`takeaway-learn-${t.run_id}`}>
              <ol className="space-y-2">
                {b.learn!.map((l, i) => (
                  <li key={i} className="rounded border border-slate-200 bg-accent/40 p-3" data-testid={`takeaway-learn-${t.run_id}-${i}`}>
                    <p className="text-sm font-semibold text-slate-900">{l.idea}</p>
                    {l.why && <p className="mt-1 text-sm text-slate-700"><span className="font-medium text-slate-500">Why: </span>{l.why}</p>}
                    {l.here && <p className="mt-1 text-sm text-slate-700"><span className="font-medium text-slate-500">In this run: </span>{l.here}<Source t={t} step={l.step} /></p>}
                    {l.next && <p className="mt-1 text-sm text-slate-900"><span className="font-medium text-slate-500">Next time: </span>{l.next}</p>}
                  </li>
                ))}
              </ol>
            </Section>
          )}
          {(b.check?.length ?? 0) > 0 && (
            <Section title="Check yourself" testid={`takeaway-check-${t.run_id}`}>
              <ul className="list-disc space-y-1 pl-5 text-sm">{b.check!.map((c, i) => <Check key={i} q={c.q} a={c.a} testid={`takeaway-check-${t.run_id}-${i}`} />)}</ul>
            </Section>
          )}
          {b.learn === undefined && !gone && (
            <p className="mt-3 text-xs text-slate-600" data-testid={`takeaway-older-${t.run_id}`}>This one is a summary, written before takeaways said what to learn from a run. <b>Rewrite</b> reads the run again and adds that.</p>
          )}
          {b.learn !== undefined && b.learn.length === 0 && (
            <p className="mt-3 text-xs text-slate-600" data-testid={`takeaway-routine-${t.run_id}`}>Nothing here outlives the run: it did what was expected. What happened is below.</p>
          )}
          {b.new_since_last.length > 0 && (
            <Section title="New since the last run" testid={`takeaway-new-${t.run_id}`}>
              <ul className="list-disc space-y-0.5 pl-5 text-sm">{b.new_since_last.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </Section>
          )}
          {b.points.length > 0 && (
            <Section title="What happened" testid={`takeaway-points-${t.run_id}`}>
              <ul className="list-disc space-y-0.5 pl-5 text-sm">{b.points.map((p, i) => <li key={i}>{p.text}<Source t={t} step={p.step} /></li>)}</ul>
            </Section>
          )}
          {b.decisions.length > 0 && (
            <Section title="What you decided" testid={`takeaway-decisions-${t.run_id}`}>
              <ul className="list-disc space-y-0.5 pl-5 text-sm">{b.decisions.map((p, i) => <li key={i}>{p.text}<Source t={t} step={p.step} /></li>)}</ul>
            </Section>
          )}
          {b.remember.length > 0 && (
            <Section title="Worth remembering" testid={`takeaway-remember-${t.run_id}`}>
              <ul className="list-disc space-y-0.5 pl-5 text-sm font-medium">{b.remember.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </Section>
          )}
          {b.open.length > 0 && (
            <Section title="Still open" testid={`takeaway-open-${t.run_id}`}>
              <ul className="list-disc space-y-0.5 pl-5 text-sm">{b.open.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </Section>
          )}
          {b.lessons.length > 0 && (
            <Section title="Feedback you gave more than once" testid={`takeaway-lessons-${t.run_id}`}>
              <ul className="space-y-1.5 text-sm">
                {b.lessons.map((l, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>{l.text}</span>
                    {applied[i]
                      ? <Button variant="link" size="sm" className="h-auto px-0 text-xs" data-testid={`takeaway-lesson-open-${t.run_id}-${i}`} onClick={() => go(`/designer/${applied[i]}`)}>Added to “{l.step}” — open in the designer</Button>
                      : l.step && <AsyncButton variant="outline" size="xs" data-testid={`takeaway-lesson-apply-${t.run_id}-${i}`} title={`Add this to the prompt of step “${l.step}”, so the first draft follows it next time. You can read and change it in the designer`} onClick={() => apply(i)}>Add to “{l.step}”</AsyncButton>}
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}

      <Section title="In your own words" testid={`takeaway-note-section-${t.run_id}`}>
        <Textarea data-testid={`takeaway-note-${t.run_id}`} rows={2} className="text-sm" value={note} onChange={(e) => onNote(e.target.value)}
          placeholder="Explain the idea above as you would to a colleague, without looking. Writing it is what makes it yours; it is kept when the takeaway is rewritten." />
      </Section>
    </article>
  );
}
