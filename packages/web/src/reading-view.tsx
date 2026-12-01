import type { ReactNode } from "react";
import { FormattedMarkdown, Linked } from "./formatted";
import { factText, humanise, isEmpty, isFact, isMapOutput, isProse, isScalar, itemTitle, sectionTitle, splitResult, tableColumns, type Effect } from "./reading";
import { Status } from "./ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/ui/table";

/**
 * A result as a person reads it (task 16.1), and the default view of every output.
 *
 * A step's result is free-form JSON, and it was shown as JSON: a tree of names and values, a document inside a text
 * field as its markdown source, and the contract's own `status` and `side_effects` in among the answer. This draws the
 * same value for reading instead — passages as formatted text, short values as a list of facts, a list of alike rows as
 * a table, a nested part under its own heading — and knows nothing about what the result is about. The JSON itself is
 * one click away in the block that holds this (Parsed and JSON in `TextSection`), unchanged.
 *
 * `whole` shows the value with nothing set aside: at a gate a person is judging the value itself, and a `status` in it
 * may be part of what they are judging.
 */
export function ReadingView({ value, whole = false }: { value: unknown; whole?: boolean }) {
  const { body, effects } = whole ? { body: value, effects: [] } : splitResult(value);
  return (
    <div data-reading="root" className="min-w-0 text-sm text-slate-800">
      <Part value={body} depth={0} />
      <Effects effects={effects} />
    </div>
  );
}

const Empty = () => <span data-reading="empty" className="italic text-slate-400">(empty)</span>;

/** A passage: markdown, formatted. */
const Prose = ({ text }: { text: string }) => <div data-reading="prose" className="md text-sm"><FormattedMarkdown text={text} /></div>;

/** A short value, with its links clickable. */
const Fact = ({ value }: { value: unknown }) => (isEmpty(value) ? <Empty /> : <span className="break-words [overflow-wrap:anywhere]"><Linked text={factText(value)} /></span>);

/** A part under its own heading. Nested parts are set in from the one that holds them, so the outline is visible. */
function Section({ title, field, depth, badge, children }: { title: string; field?: string; depth: number; badge?: ReactNode; children: ReactNode }) {
  const Heading = depth === 0 ? "h3" : "h4";
  return (
    <section data-reading="section" data-reading-field={field} className="min-w-0">
      <Heading className={`mb-1 flex flex-wrap items-center gap-2 font-semibold [overflow-wrap:anywhere] ${depth === 0 ? "text-sm text-slate-900" : "text-xs text-slate-600"}`}>
        <span className="min-w-0">{title}</span>{badge}
      </Heading>
      <div className={depth === 0 ? "min-w-0" : "min-w-0 border-l-2 border-slate-200 pl-3"}>{children}</div>
    </section>
  );
}

function Part({ value, depth }: { value: unknown; depth: number }): ReactNode {
  if (isEmpty(value)) return <Empty />;
  if (typeof value === "string") return isProse(value) ? <Prose text={value} /> : <Fact value={value} />;
  if (isScalar(value)) return <Fact value={value} />;

  // A map step: one part per item, named by the item, with how that item went.
  if (isMapOutput(value)) {
    return (
      <div data-reading="items" className="space-y-3">
        {value.map((x, i) => (
          <Section key={i} title={itemTitle(x.item, i)} depth={depth} badge={<Status value={x.status} />}>
            {/* Each item's output is a result of its own, so its bookkeeping is set aside like the step's is. */}
            {"output" in x
              ? <><Part value={splitResult(x.output).body} depth={depth + 1} /><Effects effects={splitResult(x.output).effects} /></>
              : <div data-reading="error" className="whitespace-pre-wrap text-red-700 [overflow-wrap:anywhere]">{typeof x.error === "string" ? x.error : JSON.stringify(x.error, null, 2)}</div>}
          </Section>
        ))}
      </div>
    );
  }

  if (Array.isArray(value)) {
    if (value.every(isScalar)) {
      return (
        <ul data-reading="list" className="list-disc space-y-0.5 pl-5">
          {value.map((x, i) => <li key={i}>{typeof x === "string" && isProse(x) ? <Prose text={x} /> : <Fact value={x} />}</li>)}
        </ul>
      );
    }
    const columns = tableColumns(value);
    if (columns) {
      return (
        // `Table` scrolls wide rows inside its own box: the page never scrolls sideways (AGENTS.md).
        <div data-reading="table" className="min-w-0 max-w-full">
          <Table className="text-xs">
            <TableHeader><TableRow>{columns.map((c) => <TableHead key={c} scope="col" className="normal-case">{humanise(c)}</TableHead>)}</TableRow></TableHeader>
            <TableBody>
              {(value as Record<string, unknown>[]).map((row, i) => (
                <TableRow key={i}>{columns.map((c) => <TableCell key={c} className="align-top">{c in row ? <Fact value={row[c]} /> : null}</TableCell>)}</TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      );
    }
    return (
      <div data-reading="sections" className="space-y-3">
        {value.map((x, i) => <Section key={i} title={sectionTitle(x, i)} depth={depth}><Part value={x} depth={depth + 1} /></Section>)}
      </div>
    );
  }

  // An object: its short values first, as one list of facts, then each longer or nested part under its name.
  const entries = Object.entries(value as object);
  const facts = entries.filter(([, x]) => isFact(x));
  const parts = entries.filter(([, x]) => !isFact(x));
  return (
    <div className="space-y-3">
      {facts.length > 0 && (
        <dl data-reading="facts" className="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1">
          {facts.map(([k, x]) => (
            <div key={k} className="contents" data-reading-field={k}>
              <dt className="text-slate-500 [overflow-wrap:anywhere]">{humanise(k)}</dt>
              <dd className="min-w-0 font-medium"><Fact value={x} /></dd>
            </div>
          ))}
        </dl>
      )}
      {parts.map(([k, x]) => <Section key={k} title={humanise(k)} field={k} depth={depth}><Part value={x} depth={depth + 1} /></Section>)}
    </div>
  );
}

/** "What it did": the side effects a step reported, as a line of chips under its result. Nothing when there are none. */
function Effects({ effects }: { effects: Effect[] }) {
  if (!effects.length) return null;
  return (
    <div data-reading="effects" className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-200 pt-2 text-xs">
      <span className="font-semibold text-slate-500">What it did</span>
      {effects.map((e, i) => {
        const text = [e.kind, e.ref].filter(Boolean).join(" · ");
        return (
          <span key={i} data-reading="effect" className="inline-flex min-w-0 items-center gap-1 rounded-full border border-slate-300 bg-surface px-2 py-0.5 [overflow-wrap:anywhere]">
            {e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">{text}</a> : text}
            {e.irreversible && <span className="rounded bg-red-100 px-1 text-2xs text-red-800">irreversible</span>}
          </span>
        );
      })}
    </div>
  );
}
