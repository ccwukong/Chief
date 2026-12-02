#!/usr/bin/env node
/**
 * The task study's numbers (docs/task-study.md, task 18.13): reads the participants' logs and prints, per role, the
 * share of the work that has the shape of a workflow (do for me), the share Chief can carry today, and the reasons it
 * cannot for the rest, grouped. Nothing is collected or sent anywhere: it reads the files it is given.
 *
 *   node scripts/task-study.mjs logs/*.csv            # Markdown, ready for docs/task-study-results.md
 *   node scripts/task-study.mjs logs/ --json          # every number, for a spreadsheet
 *
 * Rows whose person starts with "example" are the template's sample rows and are left out.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const COLUMNS = ["date", "person", "role", "task", "label", "how_often", "tools", "minutes", "chief_today", "why_not"];
const LABELS = ["ask", "do with me", "do for me"];
/** The review's estimates for a workflow tool (docs/task-study.md, "Why"), to read the result against. */
const ESTIMATE = { "software engineer": "35–40%", "engineering manager": "60–65%", "product owner": "50–55%", research: "not estimated" };

/** RFC 4180: quoted fields may hold commas, quotes ("") and line breaks. */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

export function role(raw) {
  const r = raw.trim().toLowerCase();
  if (/^(em|eng(ineering)? manager|engineering manager|manager)$/.test(r)) return "engineering manager";
  if (/^(po|pm|product owner|product manager)$/.test(r)) return "product owner";
  if (/^(swe|engineer|software engineer|developer|dev)$/.test(r)) return "software engineer";
  if (/^(research|researcher|analyst)$/.test(r)) return "research";
  return r;
}

/** Every logged row, checked; a row that cannot be read is reported, not guessed at. */
export function readLogs(paths) {
  const files = paths.flatMap((p) => (statSync(p).isDirectory() ? readdirSync(p).filter((f) => f.endsWith(".csv")).map((f) => join(p, f)) : [p]));
  const tasks = [], problems = [];
  for (const file of files) {
    const [head, ...rows] = parseCsv(readFileSync(file, "utf8"));
    const at = Object.fromEntries((head ?? []).map((h, i) => [h.trim().toLowerCase(), i]));
    const missing = COLUMNS.filter((c) => at[c] === undefined);
    if (missing.length) { problems.push(`${file}: missing the column${missing.length > 1 ? "s" : ""} ${missing.join(", ")}`); continue; }
    rows.forEach((r, n) => {
      const get = (c) => (r[at[c]] ?? "").trim();
      if (get("person").toLowerCase().startsWith("example")) return;
      const label = get("label").toLowerCase(), chief = get("chief_today").toLowerCase(), minutes = Number(get("minutes"));
      const line = `${file}:${n + 2}`;
      if (!LABELS.includes(label)) return problems.push(`${line}: label "${get("label")}" is not ask, do with me or do for me`);
      if (!["yes", "partly", "no"].includes(chief)) return problems.push(`${line}: chief_today "${get("chief_today")}" is not yes, partly or no`);
      if (!(minutes > 0)) return problems.push(`${line}: minutes "${get("minutes")}" is not a number above 0`);
      tasks.push({ person: get("person"), role: role(get("role")), task: get("task"), label, minutes, chief, why: get("why_not").toLowerCase() });
    });
  }
  return { tasks, problems };
}

const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

export function summarise(tasks) {
  const roles = {};
  for (const t of tasks) (roles[t.role] ??= []).push(t);
  return Object.entries(roles).sort().map(([name, ts]) => {
    const total = ts.reduce((n, t) => n + t.minutes, 0);
    const forMe = ts.filter((t) => t.label === "do for me");
    const forMeMinutes = forMe.reduce((n, t) => n + t.minutes, 0);
    const today = forMe.reduce((n, t) => n + (t.chief === "yes" ? t.minutes : t.chief === "partly" ? t.minutes / 2 : 0), 0);
    const gaps = {};
    for (const t of forMe.filter((t) => t.chief !== "yes" && t.why)) {
      const g = (gaps[t.why] ??= { reason: t.why, tasks: 0, minutes: 0 });
      g.tasks++; g.minutes += t.minutes;
    }
    const byLabel = Object.fromEntries(LABELS.map((l) => [l, pct(ts.filter((t) => t.label === l).reduce((n, t) => n + t.minutes, 0), total)]));
    return {
      role: name, people: new Set(ts.map((t) => t.person)).size, tasks: ts.length, minutes: total,
      by_label: byLabel, do_for_me_share: pct(forMeMinutes, total), chief_share_today: pct(today, total),
      estimate: ESTIMATE[name] ?? "not estimated",
      gaps: Object.values(gaps).sort((a, b) => b.minutes - a.minutes).slice(0, 5),
    };
  });
}

export function markdown(summary, problems) {
  const out = ["| Role | People | Tasks | Ask | Do with me | Do for me | Chief today | Estimate |", "|---|---|---|---|---|---|---|---|"];
  for (const s of summary) out.push(`| ${s.role} | ${s.people} | ${s.tasks} | ${s.by_label.ask}% | ${s.by_label["do with me"]}% | **${s.do_for_me_share}%** | **${s.chief_share_today}%** | ${s.estimate} |`);
  for (const s of summary) {
    if (!s.gaps.length) continue;
    out.push("", `**Why Chief cannot carry the rest — ${s.role}** (do-for-me tasks marked partly or no)`, "");
    for (const g of s.gaps) out.push(`- ${g.reason}: ${g.tasks} task${g.tasks > 1 ? "s" : ""}, ${g.minutes} minutes`);
  }
  if (problems.length) out.push("", "**Rows left out**", "", ...problems.map((p) => `- ${p}`));
  return out.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const paths = args.filter((a) => a !== "--json");
  if (!paths.length) { console.error("usage: node scripts/task-study.mjs <log.csv | folder>... [--json]"); process.exit(1); }
  const { tasks, problems } = readLogs(paths);
  const summary = summarise(tasks);
  console.log(json ? JSON.stringify({ summary, problems }, null, 2) : markdown(summary, problems));
  process.exit(tasks.length ? 0 : 1);
}
