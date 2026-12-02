import { answerGate, startRun } from "../engine/engine.ts";
import { ensureMcp } from "../ops.ts";
import { checkRouted } from "../routed.ts";
import { windowNow } from "../util/window.ts";

/** The clock windows are read by; for a wait, the real one (`CHIEF_WINDOW_NOW` only pins windows, in tests). */
const windowClock = () => windowNow().getTime();
import type { Store } from "../store/store.ts";
import { cronMatches, minuteKey } from "../util/cron.ts";

/** Runs only under `chief serve`. The minute is recorded before the run starts, so a restart cannot fire it twice. */
export function startScheduler(store: Store, launch: (runId: number) => void, now: () => Date = () => new Date()) {
  const tick = () => {
    const d = now();
    const key = minuteKey(d);
    for (const s of store.schedules()) {
      if (!s.enabled || s.last_run_at === key) continue;
      let due = false;
      try { due = cronMatches(s.cron, d); } catch { continue; }
      if (!due) continue;
      store.touchSchedule(s.id, key);
      void (async () => {
        try {
          const wf = store.getWorkflow(s.workflow_name);
          if (wf) await ensureMcp(store, wf.definition, wf.base_dir ?? process.cwd());
          const run = startRun(store, s.workflow_name, s.inputs ?? {});
          store.addEvent(run.id, "scheduled", { schedule_id: s.id, cron: s.cron });
          launch(run.id);
        } catch (e: any) {
          console.error(`schedule ${s.id} (${s.workflow_name}) could not start: ${e.message}`);
        }
      })();
    }
  };
  tick();
  const timer = setInterval(tick, Number(process.env.CHIEF_SCHEDULER_TICK_MS) || 20_000);
  return () => clearInterval(timer);
}

/** Wakes due `wait` gates by answering "check-now" (17.1) and starts queued runs (17.6). Runs only under `chief serve`. */
export function startWaker(store: Store, launch: (runId: number) => void, startQueued: () => void) {
  const checking = new Set<number>();
  const tick = () => {
    const at = Date.now();
    for (const g of store.gates({ status: "waiting" })) {
      // 20.2: a gate answered elsewhere is looked at when its next look is due.
      if (g.payload?.routed && Date.parse(g.payload.routed.next_at ?? "") <= at && !checking.has(g.id)) {
        checking.add(g.id);
        void checkRouted(store, g.id).then((r) => { if (r.drive) launch(g.run_id); }).catch((e) => console.error(`gate ${g.id} could not be checked: ${e.message}`)).finally(() => checking.delete(g.id));
        continue;
      }
      // 20.3: a step waiting for its window is woken the same way when the window opens.
      if ((g.reason !== "wait" && g.reason !== "window") || !(Date.parse(g.payload?.next_at ?? "") <= windowClock())) continue;
      try { if (answerGate(store, g.id, { option: "check-now" }).drive) launch(g.run_id); }
      catch (e: any) { console.error(`wait gate ${g.id} could not be woken: ${e.message}`); }
    }
    startQueued();
  };
  tick();
  const timer = setInterval(tick, Number(process.env.CHIEF_WAKER_TICK_MS) || 5_000);
  return () => clearInterval(timer);
}
