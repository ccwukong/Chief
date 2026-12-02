import { useEffect, useState } from "react";
import { get, tokenCount, usd } from "./api";
import { SHOW_COST } from "./features";

/** Shape of `/api/workflows/:name/cost` (19.7). */
interface Cost {
  runs: number;
  run: { median_usd: number; min_usd: number; max_usd: number; median_tokens: number } | null;
  never_ran: string[];
  cost_reported: boolean;
}

/**
 * 19.7: what a workflow usually takes, from its own completed runs. Tokens always; dollars only where cost is shown
 * (15.24) and the CLI reports it. Nothing is said for a workflow that has not completed a run.
 */
export function CostEstimate({ workflow, testid = "cost-estimate" }: { workflow: string; testid?: string }) {
  const [cost, setCost] = useState<Cost | null>(null);
  useEffect(() => {
    if (!workflow) return setCost(null);
    let live = true;
    get<Cost>(`/api/workflows/${encodeURIComponent(workflow)}/cost`).then((c) => live && setCost(c)).catch(() => live && setCost(null));
    return () => { live = false; };
  }, [workflow]);
  if (!cost) return null;
  if (!cost.runs || !cost.run) return <p className="text-xs text-slate-500" data-testid={testid} data-runs="0">No completed run yet, so there is no estimate.</p>;
  const money = SHOW_COST && cost.cost_reported ? ` · ${usd(cost.run.median_usd)} (${usd(cost.run.min_usd)}–${usd(cost.run.max_usd)})` : "";
  return (
    <p className="text-xs text-slate-500" data-testid={testid} data-runs={cost.runs}>
      A run usually takes about {tokenCount(cost.run.median_tokens)} tokens{money}, from its last {cost.runs} completed run{cost.runs === 1 ? "" : "s"}
      {cost.never_ran.length > 0 ? `; no figure yet for ${cost.never_ran.join(", ")}` : ""}.
    </p>
  );
}
