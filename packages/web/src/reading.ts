/** Shape-based reading of a free-form result (16.1, 16.4), without React; drawn by `reading-view.tsx`. */

export type Scalar = string | number | boolean | null;
export const isScalar = (v: unknown): v is Scalar => v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
export const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** `itinerary_markdown` -> "Itinerary markdown". */
export function humanise(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-\s]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

const MARKDOWN = /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|\|.+\|)|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|`[^`\n]+`/;
export const isProse = (s: string) => s.length > 120 || s.includes("\n") || MARKDOWN.test(s);

export const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0) || (isRecord(v) && Object.keys(v).length === 0);
export const isFact = (v: unknown) => isEmpty(v) || (isScalar(v) && !(typeof v === "string" && isProse(v)));
export const factText = (v: unknown): string => (isEmpty(v) ? "(empty)" : typeof v === "boolean" ? (v ? "yes" : "no") : String(v));

/** Table columns, or null: needs 2+ rows of flat objects (facts only), each column in at least half the rows. */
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
export const isMapOutput = (v: unknown): v is MapItem[] => Array.isArray(v) && v.length > 0
  && v.every((x) => isRecord(x) && typeof x.status === "string" && "item" in x && ("output" in x || "error" in x));

export function itemTitle(item: unknown, index: number): string {
  if (isRecord(item)) {
    for (const k of ["title", "name", "id"]) {
      const t = item[k];
      if (typeof t === "number" || (typeof t === "string" && t.trim() !== "" && !isProse(t))) return String(t);
    }
  } else if (typeof item === "number" || (typeof item === "string" && item.trim() !== "" && !isProse(item))) return String(item);
  return `Item ${index + 1}`;
}
export function sectionTitle(item: unknown, index: number): string {
  const t = itemTitle(item, index);
  return t === `Item ${index + 1}` ? t : `${index + 1}. ${t}`;
}

export interface Effect { kind: string; ref: string; url?: string; irreversible?: boolean }
/**
 * Strips the contract's top-level `status` and `side_effects` (a nested `status` is the author's data). A result that
 * is only a status keeps it.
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

function result(value: unknown, level: number): string {
  const { body, effects } = splitResult(value);
  const did = effects.length
    ? `\n\n**What it did**\n\n${effects.map((e) => `- ${[e.kind, e.ref].filter(Boolean).join(" · ")}${e.url ? ` (${e.url})` : ""}${e.irreversible ? " (irreversible)" : ""}`).join("\n")}`
    : "";
  return `${md(body, level)}${did}`;
}

/** What "Download .md" saves. */
export function toMarkdown(value: unknown): string {
  return `${result(value, 2)}\n`;
}

const unmark = (s: string) => s.replace(/^\s{0,3}#{1,6}\s+/gm, "").replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/`([^`\n]+)`/g, "$1").replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1");
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max).trimEnd() + " …" : s);
const count = (v: unknown) => (Array.isArray(v) ? `${v.length} item${v.length === 1 ? "" : "s"}` : `${Object.keys(v as object).length} field${Object.keys(v as object).length === 1 ? "" : "s"}`);

/** Plain-text preview for a step's collapsed row, cut at `max`. */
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
