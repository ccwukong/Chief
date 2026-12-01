import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDraft } from "./ui";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { FormattedMarkdown, JsonColours, Linked, looksLikeJson } from "./formatted";
import { ReadingView } from "./reading-view";
import { toMarkdown } from "./reading";

// Where these used to live; the pages that read them from here still do.
export { FormattedMarkdown, JsonColours, looksLikeJson };

/** Whether an element's content is taller than the element (it is clipped). Follows size changes. */
function useOverflow(ref: React.RefObject<HTMLElement>, deps: unknown[]) {
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setOver(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    for (const c of Array.from(el.children)) ro.observe(c);
    return () => ro.disconnect();
  }, deps);
  return over;
}

/**
 * Where chief's appended text begins in a recorded prompt, for runs recorded before the engine wrote it down.
 *
 * chief has always started its own part with one of three markers: the result contract, the compensation contract, or the
 * earlier steps' results; the adapter then adds the MCP sentence. Matching them is the only option for an old record, so
 * it lives here once rather than in each page (the run page carried its own copy for the collapsed preview).
 */
export function rawPromptBoundary(text: string): number | null {
  const at = [
    /\n---\n(?:Output contract|You are undoing earlier work|Results of earlier steps)/,
    /\n\nMCP servers available to you in this session:/,
  ].map((re) => text.search(re)).filter((i) => i > 0);
  return at.length ? Math.min(...at) : null;
}

type JsonView = "reading" | "parsed" | "json";

/** The one highlight every Find on the page paints with (`::highlight(chief-find)` in styles.css). */
const FIND = "chief-find";

/**
 * Find in a block (task 16.4): every place the text occurs, counted and painted, and the first one brought into view.
 *
 * The matches are read from the block as it is drawn, so what is counted is what a person can see — a table cell, a
 * heading, a formatted list — and not the JSON behind it. They are painted with the CSS Custom Highlight API, which
 * marks ranges of text without changing the DOM: wrapping matches in elements would fight React for the same nodes.
 * Where the browser has no such API the count is still right and nothing is painted. No timer: the work is done in
 * the effect that follows the render which changed the query or the content.
 */
function useFind(box: React.RefObject<HTMLElement>, query: string, deps: unknown[]): number {
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    const q = query.trim().toLowerCase();
    if (!el || !q) { setCount(0); return; }
    const ranges: Range[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const text = (n.nodeValue ?? "").toLowerCase();
      for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
        const r = document.createRange();
        r.setStart(n, i); r.setEnd(n, i + q.length);
        ranges.push(r);
      }
    }
    setCount(ranges.length);
    const registry = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined" ? CSS.highlights : null;
    let mark = registry?.get(FIND);
    if (registry && !mark) { mark = new Highlight(); registry.set(FIND, mark); }
    for (const r of ranges) mark?.add(r);
    ranges[0]?.startContainer.parentElement?.scrollIntoView({ block: "nearest" });
    return () => { for (const r of ranges) mark?.delete(r); };
  }, [query, ...deps]);
  return count;
}

let lastDownload: string | null = null;
/**
 * Save a text as a file, from the page: a Blob and a link that is clicked and removed. The Blob's address is released
 * when the next file is saved rather than on a timer — the browser needs it for as long as the save takes, and nothing
 * says when that is.
 */
export function downloadText(filename: string, text: string, type = "text/markdown;charset=utf-8") {
  if (lastDownload) URL.revokeObjectURL(lastDownload);
  const url = lastDownload = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * A labelled block of recorded text on the run page: the prompt, what a step wrote, its result.
 *
 * Markdown is shown formatted, with a switch to the raw text exactly as recorded. JSON — a result, a gate question —
 * has three views: **Reading** (the default: the value drawn for a person, `reading-view.tsx`), **Parsed** (the tree of
 * names and values) and **JSON** (the text itself, in colour). The block shows a good part of the text and grows to all
 * of it on Expand; nothing is ever cut off for good, and Copy always copies the text as recorded.
 *
 * `download` names a Markdown file and, with it, turns on Find and "Download .md" while the block is in a view meant
 * for reading (16.4): the outputs have them, the prompt does not.
 */
export function TextSection({ label, text, testid, markdown = false, empty = "(none)", appendedAt = null, download }: { label: ReactNode; text: string | null | undefined; testid: string; markdown?: boolean; empty?: string; appendedAt?: number | null; download?: string }) {
  const [raw, setRaw] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const has = text != null && text !== "";
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t); }, [copied]);
  const formatted = markdown && !raw;
  const json = !formatted && !markdown && has && looksLikeJson(text);
  const parsed = useMemo(() => { if (!json) return undefined; try { return { value: JSON.parse(text!) }; } catch { return undefined; } }, [json, text]);
  // One choice for every block, remembered. Nothing stored means Reading; "parsed" and "json" are what was stored when
  // there were two views, and they still mean what they meant.
  const [stored, setJsonView] = useDraft<JsonView>("ui:json-view", "reading");
  const view: JsonView | null = !parsed ? null : stored === "parsed" || stored === "json" ? stored : "reading";
  // What is typed in Find is kept like any other field (AGENTS.md), per block.
  const [find, setFind] = useDraft<string>(`ui:find:${download ?? testid}`, "");
  const readable = !!download && has && (formatted || view === "reading");
  const over = useOverflow(box, [text, raw, expanded, view]);
  const matches = useFind(box, readable ? find : "", [text, raw, expanded, view]);
  const tool = "rounded px-1.5 py-0.5 text-2xs font-medium";
  const quiet = `${tool} border border-slate-300 bg-surface text-slate-600 hover:bg-slate-100`;
  const pick = (on: boolean) => `${tool} ${on ? "bg-primary text-primary-foreground" : "text-slate-600 hover:bg-slate-100"}`;
  // Where chief's own text begins. Given by the engine (`appended_at`); older runs recorded nothing, so their boundary
  // falls back to the markers chief has always used, and a prompt with neither is shown whole.
  const cut = (() => {
    if (!has) return 0;
    const at = appendedAt != null && appendedAt > 0 && appendedAt < text!.length ? appendedAt : rawPromptBoundary(text!);
    return at ?? 0;
  })();
  const head = cut > 0 ? text!.slice(0, cut) : text!;
  const tail = cut > 0 ? text!.slice(cut).replace(/^\n+/, "") : "";
  const body = (t: string) => (formatted ? <FormattedMarkdown text={t} /> : view === "reading" ? <ReadingView value={parsed!.value} /> : view === "parsed" ? <JsonTree value={parsed!.value} /> : json ? <JsonColours text={t} /> : t);
  return (
    <div className="mb-3" data-testid={`${testid}-section`}>
      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="label mb-0">{label}</span>
        {has && (
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
            {readable && (
              <label className="flex items-center gap-1">
                <span className="sr-only">Find in this text</span>
                <Input type="search" data-testid={`${testid}-find`} placeholder="Find" value={find} onChange={(e) => setFind(e.target.value)} className="h-6 w-24 px-1.5 py-0 text-2xs sm:w-32" />
                {find.trim() !== "" && (
                  <span data-testid={`${testid}-find-count`} data-count={matches} aria-live="polite" className="whitespace-nowrap text-2xs text-slate-500">
                    {matches === 0 ? "No matches" : `${matches} match${matches === 1 ? "" : "es"}`}
                  </span>
                )}
              </label>
            )}
            {markdown && (
              <div className="flex rounded border border-slate-300 bg-surface p-0.5" role="group" aria-label="How to show the text">
                <Button variant="ghost" type="button" data-testid={`${testid}-formatted`} aria-pressed={!raw} className={pick(!raw)} onClick={() => setRaw(false)}>Formatted</Button>
                <Button variant="ghost" type="button" data-testid={`${testid}-raw`} aria-pressed={raw} className={pick(raw)} onClick={() => setRaw(true)}>Raw markdown</Button>
              </div>
            )}
            {view && (
              <div className="flex rounded border border-slate-300 bg-surface p-0.5" role="group" aria-label="How to show the JSON">
                <Button variant="ghost" type="button" data-testid={`${testid}-reading`} aria-pressed={view === "reading"} className={pick(view === "reading")} onClick={() => setJsonView("reading")}>Reading</Button>
                <Button variant="ghost" type="button" data-testid={`${testid}-parsed`} aria-pressed={view === "parsed"} className={pick(view === "parsed")} onClick={() => setJsonView("parsed")}>Parsed</Button>
                <Button variant="ghost" type="button" data-testid={`${testid}-json`} aria-pressed={view === "json"} className={pick(view === "json")} onClick={() => setJsonView("json")}>JSON</Button>
              </div>
            )}
            <Button variant="ghost" type="button" data-testid={`${testid}-copy`} className={quiet} onClick={() => navigator.clipboard?.writeText(text!).then(() => setCopied(true)).catch(() => {})}>{copied ? "Copied" : "Copy"}</Button>
            {readable && (
              <Button variant="ghost" type="button" data-testid={`${testid}-download`} data-filename={download} className={quiet} title={`Save this as ${download}`}
                onClick={() => downloadText(download!, parsed ? toMarkdown(parsed.value) : text!.endsWith("\n") ? text! : text! + "\n")}>Download .md</Button>
            )}
            {(over || expanded) && (
              <Button variant="ghost" type="button" data-testid={`${testid}-expand`} aria-expanded={expanded} className={quiet} onClick={() => setExpanded(!expanded)}>{expanded ? "Collapse" : "Expand"}</Button>
            )}
          </div>
        )}
      </div>
      <div className="relative">
        <div ref={box} data-testid={testid} data-format={formatted ? "formatted" : "raw"} data-lang={json ? "json" : undefined} data-view={json ? view ?? "json" : undefined} data-expanded={expanded}
          className={`overflow-auto rounded border border-slate-200 p-3 ${json && view !== "reading" ? "bg-slate-50 leading-relaxed text-slate-700" : "bg-surface"} ${expanded ? "" : "max-h-[28rem]"} ${formatted ? "md text-sm" : view === "reading" || view === "parsed" ? "text-sm" : "mono whitespace-pre-wrap break-words"}`}>
          {!has ? <span className="text-slate-500">{empty}</span> : (<>
            {body(head)}
            {tail && (
              <>
                {/* The boundary, in words. The prompt the author wrote used to run straight into chief's own instructions,
                    so the numbered output contract read as if the author had written it (asked 2026-11-22: "it looks like
                    appended by chief system itself, why is this needed?"). It is appended — and this is where. */}
                <div data-testid={`${testid}-appended`} className="my-3 border-t border-dashed border-slate-300 pt-2 text-2xs font-semibold uppercase tracking-wide text-slate-500"
                  title="Chief adds this to every agent prompt so it gets a machine-readable result: the JSON contract, the steps before this one, and the MCP servers it may use. The step's own prompt is above.">
                  Appended by Chief, not by the step
                </div>
                {body(tail)}
              </>
            )}
          </>)}
        </div>
        {over && !expanded && (
          <Button variant="ghost" type="button" data-testid={`${testid}-more`} onClick={() => setExpanded(true)}
            className="absolute inset-x-px bottom-px flex h-10 items-end justify-center rounded-b bg-gradient-to-t from-surface via-surface/90 to-transparent pb-1 text-2xs font-medium text-primary hover:underline">
            Show all
          </Button>
        )}
      </div>
    </div>
  );
}

const label = (v: unknown) => (Array.isArray(v) ? `${v.length} item${v.length === 1 ? "" : "s"}` : `${Object.keys(v as object).length} field${Object.keys(v as object).length === 1 ? "" : "s"}`);

/**
 * Parsed JSON as a readable tree: a field's name next to its value, list items numbered, text with
 * its real line breaks and clickable links, nested parts folded open (and foldable).
 */
export function JsonTree({ value, depth = 0 }: { value: unknown; depth?: number }): ReactNode {
  if (value === null) return <span data-json="word" className="text-purple-700">null</span>;
  if (typeof value === "boolean") return <span data-json="word" className="text-purple-700">{String(value)}</span>;
  if (typeof value === "number") return <span data-json="number" className="text-amber-700">{value}</span>;
  if (typeof value === "string") {
    if (!value) return <span className="italic text-slate-400">(empty)</span>;
    return <span data-json="text" className="whitespace-pre-wrap break-words text-slate-800 [overflow-wrap:anywhere]"><Linked text={value} /></span>;
  }
  const entries: [string, unknown][] = Array.isArray(value) ? value.map((v, i) => [String(i + 1), v]) : Object.entries(value as object);
  if (!entries.length) return <span className="italic text-slate-400">{Array.isArray(value) ? "(no items)" : "(no fields)"}</span>;
  const list = Array.isArray(value);
  return (
    <dl data-json-tree={list ? "list" : "object"} className={`grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1 ${depth ? "border-l-2 border-slate-200 pl-3" : ""}`}>
      {entries.map(([k, v]) => {
        const nested = v !== null && typeof v === "object" && (Array.isArray(v) ? v.length : Object.keys(v as object).length) > 0;
        return (
          <div key={k} className="contents" data-json-field={list ? undefined : k}>
            <dt className={`py-0.5 font-medium ${list ? "text-slate-400" : "text-sky-800"} [overflow-wrap:anywhere]`}>{list ? `${k}.` : k}</dt>
            <dd className="min-w-0 py-0.5">
              {nested ? (
                <details open={depth < 3} className="group">
                  <summary className="cursor-pointer select-none text-xs text-slate-500">{label(v)}</summary>
                  <div className="mt-1"><JsonTree value={v} depth={depth + 1} /></div>
                </details>
              ) : <JsonTree value={v} depth={depth + 1} />}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * A short preview on a node row. When the text is longer than the preview, a fade and "more"
 * say so; the row opens the full text.
 */
export function Preview({ children, testid, error = false, plain = false }: { children: ReactNode; testid: string; error?: boolean; plain?: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  const over = useOverflow(box, [children]);
  return (
    <div className="relative">
      <pre ref={box} data-testid={testid} data-clipped={over} className={`mono max-h-24 overflow-hidden whitespace-pre-wrap break-words rounded p-1.5 ${error ? "bg-red-50 text-red-800" : "bg-slate-50 text-slate-700"}`}>
        {!error && !plain && typeof children === "string" && /^\s*[{[]/.test(children) ? <JsonColours text={children} /> : children}
      </pre>
      {over && (
        <span data-testid={`${testid}-more`} className={`pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end justify-end rounded-b bg-gradient-to-t ${error ? "from-red-50" : "from-slate-50"} to-transparent px-2 pb-0.5 text-2xs font-medium text-primary`}>
          more · click to read all
        </span>
      )}
    </div>
  );
}
