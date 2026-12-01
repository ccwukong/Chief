import type { ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Markdown as formatted text. HTML tags in the text are left out, never rendered (the raw view
 * shows them), and links open in a new tab: what an agent wrote cannot change the page.
 */
export function FormattedMarkdown({ text }: { text: string }) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} components={{
      a: ({ node: _n, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer" />,
      // A ```json block is coloured like the results are.
      code: ({ node: _n, className, children, ...p }) => /language-json/.test(className ?? "") && typeof children === "string"
        ? <code className={className} data-lang="json" {...p}><JsonColours text={children} /></code>
        : <code className={className} {...p}>{children}</code>,
    }}>
      {text}
    </Markdown>
  );
}

/** Whether a text is JSON (an object or a list), as results and gate questions are. */
export const looksLikeJson = (text: string | null | undefined) => !!text && /^\s*[{[]/.test(text);

// Keys, strings, numbers, and true / false / null. Works on a cut-off text too (a preview).
const JSON_TOKEN = /("(?:\\.|[^"\\])*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;

/**
 * JSON with its parts in colour: names, text, numbers, and true / false / null. The characters are
 * exactly those of the text (colour only), so it reads, selects and copies as before.
 */
export function JsonColours({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let last = 0, k = 0;
  for (const m of text.matchAll(JSON_TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    if (m[1] !== undefined) {
      out.push(<span key={k++} data-json={m[2] ? "key" : "string"} className={m[2] ? "text-sky-800" : "text-emerald-700"}>{m[1]}</span>);
      if (m[2]) out.push(m[2]);
    } else if (m[3] !== undefined) out.push(<span key={k++} data-json="number" className="text-amber-700">{m[3]}</span>);
    else out.push(<span key={k++} data-json="word" className="text-purple-700">{m[4]}</span>);
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

const URL_IN_TEXT = /(https?:\/\/[^\s<>"')\]]+)/g;

/** Text with its links clickable (opening in a new tab). */
export function Linked({ text }: { text: string }) {
  const parts = text.split(URL_IN_TEXT);
  return <>{parts.map((p, i) => (i % 2 ? <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="text-primary underline">{p}</a> : p))}</>;
}
