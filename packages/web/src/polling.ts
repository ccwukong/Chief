import { useEffect, useRef, useState } from "react";

/** The one module the web UI may own a timer in (`local/no-raw-timers`; docs/guardrails.md rule 2). */

/** Run `run` now, then every `everyMs`, for as long as the component is mounted. */
export function usePolling(run: () => void, everyMs: number | null, deps: readonly unknown[] = []) {
  // Latest `run` via ref, so a new closure does not re-arm the interval.
  const latest = useRef(run);
  useEffect(() => { latest.current = run; });

  useEffect(() => {
    if (everyMs == null) return;
    let live = true;
    const tick = () => { if (live) latest.current(); };
    tick();
    const t = setInterval(tick, everyMs);
    return () => { live = false; clearInterval(t); };
  }, [everyMs, ...deps]);
}

/** `reveal(testid)` scrolls that element into view after the render that created it. */
export function useReveal(): (testid: string | null) => void {
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!target) return;
    document.querySelector(`[data-testid="${target}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTarget(null);
  }, [target]);
  return setTarget;
}
