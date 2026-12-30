/** Days and a time in words, kept as a cron expression (25.6). The engine keeps the only cron parser. */
import { useCallback, useEffect, useState } from "react";
import { api, get } from "./api";
import { AsyncButton, ErrorBox } from "./ui";
import { Input } from "./components/ui/input";
import { Select } from "./components/ui/select";
import { type Obj } from "./run-inputs";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** The day part of each choice; `hourly` has no time of its own. */
const CHOICES: [value: string, label: string][] = [
  ["1-5", "Every weekday"], ["*", "Every day"], ...[1, 2, 3, 4, 5, 6, 0].map((d): [string, string] => [String(d), `Every ${DAYS[d]}`]), ["hourly", "Every hour"],
];

/** What the picker can show, or null for an expression written by hand. */
export function readWhen(cron: string): { days: string; time: string } | null {
  const [m, h, dom, mon, dow, ...more] = cron.trim().split(/\s+/);
  if (more.length || dom !== "*" || mon !== "*" || !/^\d{1,2}$/.test(m ?? "")) return null;
  if (h === "*" && dow === "*" && m === "0") return { days: "hourly", time: "" };
  if (!/^\d{1,2}$/.test(h ?? "") || Number(h) > 23 || Number(m) > 59 || !CHOICES.some(([v]) => v === dow)) return null;
  return { days: dow, time: `${h.padStart(2, "0")}:${m.padStart(2, "0")}` };
}
const writeWhen = (days: string, time: string) => {
  if (days === "hourly") return "0 * * * *";
  const [h, m] = (time || "09:00").split(":").map(Number);
  return `${m} ${h} * * ${days}`;
};

export function WhenPicker({ cron, onChange, testid }: { cron: string; onChange: (cron: string) => void; testid: string }) {
  const at = readWhen(cron);
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid={testid} data-cron={cron}>
      <Select data-testid={`${testid}-days`} aria-label="Which days" className="w-auto" value={at?.days ?? (cron.trim() ? "custom" : "")}
        onChange={(e) => { if (e.target.value !== "custom" && e.target.value) onChange(writeWhen(e.target.value, at?.time ?? "")); }}>
        {!cron.trim() && <option value="">Choose the days…</option>}
        {CHOICES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        {!at && cron.trim() !== "" && <option value="custom">Custom</option>}
      </Select>
      {at && at.days !== "hourly" && (
        <>
          <span className="text-sm text-slate-600">at</span>
          <Input type="time" data-testid={`${testid}-time`} aria-label="At what time" className="w-auto" value={at.time} onChange={(e) => { if (e.target.value) onChange(writeWhen(at.days, e.target.value)); }} />
        </>
      )}
    </span>
  );
}

/** `2026-12-31T10:00` (local) as people say it. */
export function nextText(at: string | null | undefined): string {
  const d = new Date(String(at ?? ""));
  if (Number.isNaN(d.getTime())) return "";
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const ahead = Math.floor((d.getTime() - day.getTime()) / 86_400_000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `${ahead === 0 ? "today" : ahead === 1 ? "tomorrow" : d.toLocaleDateString([], { weekday: "long", ...(ahead > 6 ? { month: "short", day: "numeric" } : {}) })} at ${time}`;
}

/** "Run this again by itself": one press after a good run, or on the workflow's page. Says when it runs next once it does. */
export function ScheduleThis({ workflow, inputs, title }: { workflow: string; inputs: Obj; title: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => get(`/api/schedules?workflow=${encodeURIComponent(workflow)}`).then(setRows).catch(() => setRows(null)), [workflow]);
  useEffect(() => { void load(); }, [load]);
  if (!rows) return null;
  const on = rows.filter((r) => r.enabled);
  return (
    <div data-testid="schedule-this" data-scheduled={on.length > 0} className="text-sm">
      {on.length > 0 ? (
        <p>
          {on.map((r) => <span key={r.id} data-testid={`schedule-this-${r.id}`} className="block">Runs by itself {r.description}. Next: <b>{nextText(r.next_run_at)}</b>.</span>)}
          <span className="text-slate-600">It runs while Chief is open. <a className="text-primary underline" href="#/schedules">Change it</a></span>
        </p>
      ) : (
        <>
          <div className="mb-1.5 font-medium">{title}</div>
          <div className="flex flex-wrap items-center gap-2">
            <WhenPicker cron={cron} onChange={setCron} testid="schedule-this-when" />
            <AsyncButton data-testid="schedule-this-add" variant="outline" onClick={async () => {
              setError(null);
              try { await api("POST", "/api/schedules", { workflow, cron, inputs, missed: "catch-up" }); await load(); } catch (e: any) { setError(e.message); }
            }}>Schedule it</AsyncButton>
          </div>
        </>
      )}
      <ErrorBox error={error} testid="schedule-this-error" />
    </div>
  );
}
