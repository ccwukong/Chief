/**
 * A small code editor for YAML (15.135): colours, line numbers, Tab that indents and Enter that keeps the indent (one
 * level more after a `key:` or a `- ` item). Built the way `JsonEditor` is — a real <Textarea> laid over the coloured
 * text — so what is typed, selected, pasted and undone behaves as in any text box, and no editor library is shipped.
 *
 * The colours are the JSON editor's, so the two read as one family and both themes are already covered: keys sky,
 * strings emerald, numbers and `{{templates}}` amber, true/false/null purple, comments slate.
 */
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Textarea } from "./components/ui/textarea";

const KEY = /^(\s*(?:-\s+)*)("[^"]*"|'[^']*'|[^\s#'"{}[\],:-][^#{}[\],:]*?)(\s*:)(?=\s|$)/;
const VALUE = /(^|\s)(#.*)$|("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')|(\{\{[^}]*\}\})|([A-Za-z0-9_-]+)(?=\s*:(?:\s|$))|(-?\b\d+(?:\.\d+)?\b)|\b(true|false|null|yes|no)\b|(~)/g;
const BLOCK_START = /:\s*[|>][-+0-9]*\s*(#.*)?$/;

const span = (key: number, kind: string, cls: string, text: string) => <span key={key} data-yaml={kind} className={cls}>{text}</span>;

/** The rest of a line after its key: strings, templates, flow-map keys, numbers, booleans, a trailing comment. */
function value(text: string, out: ReactNode[], k: { n: number }) {
  let last = 0;
  for (const m of text.matchAll(VALUE)) {
    let at = m.index ?? 0;
    if (m[2] !== undefined) at += m[1].length; // the space before a comment is plain
    if (at > last) out.push(text.slice(last, at));
    if (m[2] !== undefined) out.push(span(k.n++, "comment", "text-slate-500 italic", m[2]));
    else if (m[3] !== undefined) out.push(span(k.n++, "string", "text-emerald-700", m[3]));
    else if (m[4] !== undefined) out.push(span(k.n++, "template", "text-amber-700", m[4]));
    else if (m[5] !== undefined) out.push(span(k.n++, "key", "text-sky-800", m[5]));
    else if (m[6] !== undefined) out.push(span(k.n++, "number", "text-amber-700", m[6]));
    else out.push(span(k.n++, "word", "text-purple-700", m[7] ?? m[8]));
    last = at + (m[2] ?? m[0]).length;
  }
  if (last < text.length) out.push(text.slice(last));
}

/** YAML with its syntax coloured. The text of a block scalar (`prompt: |`) is prose: only its `{{templates}}` are coloured. */
export function YamlColours({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const k = { n: 0 };
  let block: number | null = null; // the indent of the line that opened a block scalar
  text.split("\n").forEach((line, i) => {
    if (i > 0) out.push("\n");
    const indent = line.match(/^\s*/)![0].length;
    if (block !== null && (line.trim() === "" || indent > block)) {
      let last = 0;
      for (const m of line.matchAll(/\{\{[^}]*\}\}/g)) {
        if ((m.index ?? 0) > last) out.push(line.slice(last, m.index));
        out.push(span(k.n++, "template", "text-amber-700", m[0]));
        last = (m.index ?? 0) + m[0].length;
      }
      if (last < line.length) out.push(line.slice(last));
      return;
    }
    block = null;
    if (/^\s*#/.test(line)) { out.push(span(k.n++, "comment", "text-slate-500 italic", line)); return; }
    const key = line.match(KEY);
    let rest = line;
    if (key) {
      out.push(key[1].replace(/-/g, "") === key[1] ? key[1] : <span key={k.n++} className="text-slate-500">{key[1]}</span>);
      out.push(span(k.n++, "key", "text-sky-800", key[2]), key[3]);
      rest = line.slice(key[0].length);
    } else {
      const dash = line.match(/^(\s*(?:-\s+)+)/);
      if (dash) { out.push(<span key={k.n++} className="text-slate-500">{dash[1]}</span>); rest = line.slice(dash[1].length); }
    }
    value(rest, out, k);
    if (BLOCK_START.test(line)) block = indent;
  });
  return <>{out}</>;
}

export function YamlEditor({ value: text, onChange, testid, rows = 14, maxRows = 22, placeholder, ariaLabel }: { value: string; onChange: (v: string) => void; testid?: string; rows?: number; maxRows?: number; placeholder?: string; ariaLabel?: string }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const pendingCursor = useRef<number | null>(null);
  const lines = Math.max(text.split("\n").length, rows);

  const edit = (from: number, to: number, insert: string, cursor: number) => {
    pendingCursor.current = cursor;
    onChange(text.slice(0, from) + insert + text.slice(to));
  };
  // A controlled text box puts the cursor at the end when its value is replaced: put it back before the next key arrives.
  useLayoutEffect(() => {
    if (pendingCursor.current == null) return;
    area.current?.setSelectionRange(pendingCursor.current, pendingCursor.current);
    pendingCursor.current = null;
  }, [text]);
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const a = e.currentTarget.selectionStart, b = e.currentTarget.selectionEnd;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Tab" && !e.shiftKey) { e.preventDefault(); edit(a, b, "  ", a + 2); return; }
    if (e.key === "Enter") {
      e.preventDefault();
      const line = text.slice(text.lastIndexOf("\n", a - 1) + 1, a);
      const indent = line.match(/^\s*/)![0];
      // After `key:` (or `key: |`) the value goes one level in; after a list item, the next item lines up with it.
      const deeper = /:\s*([|>][-+0-9]*)?\s*$/.test(line) ? "  " : "";
      const item = !deeper && /^\s*-\s+\S/.test(line) ? "- " : "";
      const insert = `\n${indent}${deeper}${item}`;
      edit(a, b, insert, a + insert.length);
    }
  };

  return (
    <div data-testid={testid ? `${testid}-code` : undefined} className="relative overflow-auto rounded border border-slate-300 bg-surface focus-within:border-ring" style={{ maxHeight: `${maxRows * 1.5 + 1}em` }}>
      <div className="mono flex min-w-max text-xs leading-[1.5]">
        <div aria-hidden="true" className="sticky left-0 z-10 select-none border-r border-slate-200 bg-slate-50 px-2 py-1.5 text-right text-slate-400">
          {Array.from({ length: lines }, (_, i) => <div key={i}>{i + 1}</div>)}
        </div>
        <div className="relative grid min-w-0 flex-1">
          <pre aria-hidden="true" data-testid={testid ? `${testid}-colours` : undefined} className="pointer-events-none col-start-1 row-start-1 m-0 whitespace-pre px-2 py-1.5"><YamlColours text={text} />{"\n"}</pre>
          <Textarea ref={area} data-testid={testid} aria-label={ariaLabel} spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off" rows={lines} placeholder={placeholder}
            className="col-start-1 row-start-1 h-full w-full resize-none overflow-hidden whitespace-pre border-0 bg-transparent px-2 py-1.5 text-transparent caret-slate-900 outline-none placeholder:text-slate-400"
            style={{ font: "inherit", lineHeight: "inherit" }} value={text} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} />
        </div>
      </div>
    </div>
  );
}
