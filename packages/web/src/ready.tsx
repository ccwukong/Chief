/** Whether a workflow would run on this machine, in one line, with the one thing to fix (26.2). */
import { useEffect, useState } from "react";
import { api } from "./api";
import { AsyncButton, Spinner } from "./ui";

interface Item { text: string; label?: string; href?: string; command?: string }
interface Ready { state: "ready" | "blocked" | "attention" | "unknown" | "off"; items: Item[] }

const TONE: Record<string, string> = { blocked: "border-red-300 bg-red-50 text-red-900", attention: "border-amber-300 bg-amber-50 text-amber-900", unknown: "border-slate-200 bg-slate-50 text-slate-700" };
const LEAD: Record<string, string> = { blocked: "It would not run yet.", attention: "Check this first.", unknown: "Not checked." };

/** Give `workflow` for a stored one, `definition` for one that is only proposed. */
export function ReadyLine({ workflow, definition }: { workflow?: string; definition?: unknown }) {
  const [r, setR] = useState<Ready | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const ask = (again: boolean) => api<Ready>("POST", "/api/workflows/ready", { ...(workflow ? { workflow } : { definition }), ...(again ? { again } : {}) })
    .then((x) => { setR(x); setFailed(null); }).catch((e) => setFailed(e.message));
  // A proposal is a new object at each poll; its content is what matters.
  const subject = workflow ?? JSON.stringify(definition);
  useEffect(() => { setR(null); void ask(false); }, [subject]);

  const again = <AsyncButton variant="outline" size="sm" data-testid="ready-again" onClick={() => ask(true)}>Check again</AsyncButton>;
  if (failed) return <div data-testid="ready" data-state="error" className="flex flex-wrap items-center gap-2 text-sm text-slate-600"><span className="min-w-0 [overflow-wrap:anywhere]">Chief could not check it: {failed}</span>{again}</div>;
  if (!r) return <p data-testid="ready" data-state="checking" role="status" className="flex items-center gap-2 text-sm text-slate-500"><Spinner /> Checking that it can run…</p>;
  if (r.state === "off" && !r.items.length) return null;
  if (r.state === "ready") return (
    <p data-testid="ready" data-state="ready" className="text-sm text-slate-600"><span className="font-semibold text-green-800">✓ Ready</span>{r.items.map((i) => <span key={i.text}> · {i.text}</span>)}</p>
  );
  // One thing at a time: the next one shows when this is settled.
  const first = r.items[0], tone = r.state === "off" ? "blocked" : r.state;
  return (
    <div data-testid="ready" data-state={r.state} className={`rounded border px-3 py-2 text-sm ${TONE[tone]}`}>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]"><b>{LEAD[tone]}</b> {first.text}{first.command && <> <code className="mono" data-testid="ready-command">{first.command}</code></>}</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {first.href && <a data-testid="ready-fix" className="font-medium underline" href={first.href}>{first.label}</a>}
        {again}
        {r.items.length > 1 && <span className="text-xs">{r.items.length - 1} more after this</span>}
      </div>
    </div>
  );
}
