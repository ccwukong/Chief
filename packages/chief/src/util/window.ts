/**
 * 20.3: a step held to a time window, in local time. `days`: "mon-fri", "sat,sun", "mon,wed,fri" (default every day);
 * `hours`: "09:00-17:00" (default the whole day; an end before the start runs over midnight).
 */
export interface Window { days?: string; hours?: string }

const DAY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** `CHIEF_WINDOW_NOW` pins the clock (tests only), as `CHIEF_SCHEDULER_NOW` does for schedules. */
export const windowNow = () => (process.env.CHIEF_WINDOW_NOW ? new Date(process.env.CHIEF_WINDOW_NOW) : new Date());

export function parseDays(spec?: string): Set<number> | string {
  if (!spec) return new Set([0, 1, 2, 3, 4, 5, 6]);
  const out = new Set<number>();
  for (const part of spec.toLowerCase().split(",").map((p) => p.trim()).filter(Boolean)) {
    const [a, b] = part.split("-").map((p) => DAY.indexOf(p.slice(0, 3)));
    if (a < 0 || (part.includes("-") && b < 0)) return `"${part}" is not a day: use mon, tue, wed, thu, fri, sat, sun, a range such as mon-fri, or a list`;
    if (!part.includes("-")) out.add(a);
    else for (let d = a; ; d = (d + 1) % 7) { out.add(d); if (d === b) break; }
  }
  return out;
}

export function parseHours(spec?: string): [number, number] | string {
  if (!spec) return [0, 24 * 60];
  const m = spec.match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
  if (!m) return `"${spec}" is not a span of hours: write it as 09:00-17:00`;
  const [h1, m1, h2, m2] = m.slice(1).map(Number);
  if (h1 > 23 || h2 > 24 || m1 > 59 || m2 > 59) return `"${spec}" is not a span of hours`;
  return [h1 * 60 + m1, h2 * 60 + m2];
}

/** A problem string, or nothing when the window can be read. */
export function checkWindow(w: Window): string | null {
  const d = parseDays(w.days), h = parseHours(w.hours);
  return typeof d === "string" ? d : typeof h === "string" ? h : null;
}

export function inWindow(w: Window, at: Date): boolean {
  const days = parseDays(w.days), hours = parseHours(w.hours);
  if (typeof days === "string" || typeof hours === "string") return true;
  const minute = at.getHours() * 60 + at.getMinutes();
  const [from, to] = hours;
  if (from <= to) return days.has(at.getDay()) && minute >= from && minute < to;
  // Over midnight: the part after midnight belongs to the day before.
  if (minute >= from) return days.has(at.getDay());
  const yesterday = (at.getDay() + 6) % 7;
  return minute < to && days.has(yesterday);
}

/** The first minute from `at` on that is in the window (within eight days), or `at` itself when it already is. */
export function nextWindowStart(w: Window, at: Date): Date {
  const t = new Date(at);
  t.setSeconds(0, 0);
  for (let i = 0; i <= 8 * 24 * 60; i++) {
    if (inWindow(w, t)) return t;
    t.setMinutes(t.getMinutes() + 1);
  }
  return t;
}

export const describeWindow = (w: Window) => [w.days ? `on ${w.days}` : null, w.hours ? `between ${w.hours.replace("-", " and ")}` : null].filter(Boolean).join(", ") || "at any time";
