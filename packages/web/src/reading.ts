/**
 * How a step's result is read by a person (tasks 16.1 and 16.4): the decisions, with no React in them.
 *
 * A result is free-form JSON, so nothing here knows a schema. It looks at the shape of a value and says what it is to
 * a reader: a sentence or a document (prose), a short fact, a table, a list, or a part with a name. `reading-view.tsx`
 * draws those; `toMarkdown` writes the same reading as a Markdown file.
 */

export type Scalar = string | number | boolean | null;
export const isScalar = (v: unknown): v is Scalar => v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
export const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** A field's name as a label: `itinerary_markdown` is "Itinerary markdown", `pr-url` is "Pr url". */
export function humanise(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-\s]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

// A heading, a list item, a quote, a code fence or a table row at the start of a line; or bold, a link or code inline.
const MARKDOWN = /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|\|.+\|)|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|`[^`\n]+`/;
/** Text that is read as a passage rather than as a value: long, on several lines, or written as markdown. */
export const isProse = (s: string) => s.length > 120 || s.includes("\n") || MARKDOWN.test(s);

/** Nothing to show: `null`, an empty text, a list or an object with nothing in it. */
export const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0) || (isRecord(v) && Object.keys(v).length === 0);
/** A value that fits on a line beside its label. */
export const isFact = (v: unknown) => isEmpty(v) || (isScalar(v) && !(typeof v === "string" && isProse(v)));
/** A fact as text. */
export const factText = (v: unknown): string => (isEmpty(v) ? "(empty)" : typeof v === "boolean" ? (v ? "yes" : "no") : String(v));

/**
 * The columns of a list that reads as a table, or `null` when it does not: at least two rows, every row an object of
 * facts only, and every column present in at least half the rows. A row with a nested part or a passage of text is
 * not a table row — a cell cannot hold it — so that list is shown as numbered sections instead.
 */
export function tableColumns(rows: unknown): string[] | null {
  if (!Array.isArray(rows) || rows.length < 2 || !rows.every(isRecord)) return null;
  const seen = new Map<string, number>();
  for (const row of rows as Record<string, unknown>[]) {
    for (const [k, v] of Object.entries(row)) {
      if (!isFact(v) || (v !== null && typeof v === "object")) return null;
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
  }
  const columns = [...seen.keys()];
  if (columns.length === 0 || columns.length > 8) return null;
  return columns.every((k) => seen.get(k)! * 2 >= rows.length) ? columns : null;
}

export interface MapItem { item: unknown; status: string; output?: unknown; error?: unknown }
/** What a map step returns: one entry per item, with that item's status and its result or its error. */
export const isMapOutput = (v: unknown): v is MapItem[] => Array.isArray(v) && v.length > 0
  && v.every((x) => isRecord(x) && typeof x.status === "string" && "item" in x && ("output" in x || "error" in x));

/** What to call one entry of a list: its own title, name or id, or its place in the list. */
export function itemTitle(item: unknown, index: number): string {
  if (isRecord(item)) {
    for (const k of ["title", "name", "id"]) {
      const t = item[k];
      if (typeof t === "number" || (typeof t === "string" && t.trim() !== "" && !isProse(t))) return String(t);
    }
  } else if (typeof item === "number" || (typeof item === "string" && item.trim() !== "" && !isProse(item))) return String(item);
  return `Item ${index + 1}`;
}
/** The heading of a numbered section: its number, and its title when it has one. */
export function sectionTitle(item: unknown, index: number): string {
  const t = itemTitle(item, index);
  return t === `Item ${index + 1}` ? t : `${index + 1}. ${t}`;
}

export interface Effect { kind: string; ref: string; url?: string; irreversible?: boolean }
/**
 * A result without its bookkeeping. `status` and `side_effects` are the agent contract's own fields: the engine reads
 * them, and a person reading the result does not want them mixed into it. The side effects are returned apart, to be
 * shown as "What it did". Top level only — a nested `status` is the author's own data.
 *
 * A result that is nothing but its status keeps it: an empty page would say less than "Status: ok".
 */
export function splitResult(value: unknown): { body: unknown; effects: Effect[] } {
  if (!isRecord(value)) return { body: value, effects: [] };
  const listed = Array.isArray(value.side_effects);
  const effects: Effect[] = listed
    ? (value.side_effects as unknown[]).filter(isRecord).map((e) => ({
      kind: String(e.kind ?? "effect"), ref: e.ref == null ? "" : String(e.ref),
      ...(typeof e.url === "string" && /^https?:\/\//.test(e.url) ? { url: e.url } : {}),
      ...(e.irreversible ? { irreversible: true } : {}),
    }))
    : [];
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (k !== "status" && !(k === "side_effects" && listed)) body[k] = v;
  if (Object.keys(body).length === 0 && "status" in value) return { body: { status: value.status }, effects };
  return { body, effects };
}

const errorText = (e: unknown) => (typeof e === "string" ? e : JSON.stringify(e, null, 2));
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

function md(v: unknown, level: number): string {
  const h = "#".repeat(Math.min(level, 6));
  if (isEmpty(v)) return "(empty)";
  if (typeof v === "string") return v;
  if (isScalar(v)) return factText(v);
  if (isMapOutput(v)) {
    return v.map((x, i) => `${h} ${itemTitle(x.item, i)} (${x.status.replace("_", " ")})\n\n${"output" in x ? result(x.output, level + 1) : `Error: ${errorText(x.error)}`}`).join("\n\n");
  }
  if (Array.isArray(v)) {
    if (v.every(isScalar)) return v.map((x) => `- ${factText(x)}`).join("\n");
    const columns = tableColumns(v);
    if (columns) {
      return [
        `| ${columns.map((c) => cell(humanise(c))).join(" | ")} |`,
        `| ${columns.map(() => "---").join(" | ")} |`,
        ...(v as Record<string, unknown>[]).map((row) => `| ${columns.map((c) => (c in row ? cell(factText(row[c])) : "")).join(" | ")} |`),
      ].join("\n");
    }
    return v.map((x, i) => `${h} ${sectionTitle(x, i)}\n\n${md(x, level + 1)}`).join("\n\n");
  }
  const entries = Object.entries(v as object);
  const facts = entries.filter(([, x]) => isFact(x));
  const parts: string[] = [];
  if (facts.length) parts.push(facts.map(([k, x]) => `- **${humanise(k)}:** ${factText(x)}`).join("\n"));
  for (const [k, x] of entries) if (!isFact(x)) parts.push(`${h} ${humanise(k)}\n\n${md(x, level + 1)}`);
  return parts.join("\n\n");
}

/** A result — a step's, or one item's of a map step — without its bookkeeping, and what it did after it. */
function result(value: unknown, level: number): string {
  const { body, effects } = splitResult(value);
  const did = effects.length
    ? `\n\n**What it did**\n\n${effects.map((e) => `- ${[e.kind, e.ref].filter(Boolean).join(" · ")}${e.url ? ` (${e.url})` : ""}${e.irreversible ? " (irreversible)" : ""}`).join("\n")}`
    : "";
  return `${md(body, level)}${did}`;
}

/** The reading view as a Markdown document: what "Download .md" saves. */
export function toMarkdown(value: unknown): string {
  return `${result(value, 2)}\n`;
}

/** Markdown with its marks taken off, for a preview that is plain text. */
const unmark = (s: string) => s.replace(/^\s{0,3}#{1,6}\s+/gm, "").replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/`([^`\n]+)`/g, "$1").replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1");
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max).trimEnd() + " …" : s);
const count = (v: unknown) => (Array.isArray(v) ? `${v.length} item${v.length === 1 ? "" : "s"}` : `${Object.keys(v as object).length} field${Object.keys(v as object).length === 1 ? "" : "s"}`);

/**
 * A few lines that say what a result is, for a step's collapsed row: the first passage of text, then the first facts,
 * then what else is in it. Plain text, cut at `max` — the row opens the whole result.
 */
export function previewText(value: unknown, max = 420): string {
  const { body } = splitResult(value);
  const lines: string[] = [];
  const list = (v: unknown[]) => {
    if (isMapOutput(v)) {
      const by = new Map<string, number>();
      for (const x of v) by.set(x.status, (by.get(x.status) ?? 0) + 1);
      lines.push(`${count(v)}: ${[...by].map(([s, n]) => `${n} ${s.replace("_", " ")}`).join(", ")}`);
      v.slice(0, 5).forEach((x, i) => lines.push(`${i + 1}. ${itemTitle(x.item, i)}`));
    } else v.slice(0, 5).forEach((x, i) => lines.push(isScalar(x) ? `- ${clip(unmark(factText(x)), 160)}` : `${i + 1}. ${itemTitle(x, i)}`));
    if (v.length > 5) lines.push(`… and ${v.length - 5} more`);
  };
  if (isEmpty(body)) return "(empty)";
  if (typeof body === "string") return clip(unmark(body), max);
  if (isScalar(body)) return factText(body);
  if (Array.isArray(body)) { if (!isMapOutput(body)) lines.push(count(body)); list(body); return clip(lines.join("\n"), max); }
  const entries = Object.entries(body as object);
  const prose = entries.find(([, x]) => typeof x === "string" && isProse(x));
  if (prose) lines.push(clip(unmark(prose[1] as string).trim(), 280));
  for (const [k, x] of entries.filter(([, x]) => isFact(x)).slice(0, 4)) lines.push(`${humanise(k)}: ${factText(x)}`);
  for (const [k, x] of entries) {
    if (isFact(x) || x === prose?.[1]) continue;
    if (typeof x === "string") lines.push(`${humanise(k)}: ${clip(unmark(x).replace(/\s+/g, " "), 80)}`);
    else { lines.push(`${humanise(k)}: ${count(x)}`); if (Array.isArray(x)) list(x); }
  }
  return clip(lines.join("\n"), max);
}
