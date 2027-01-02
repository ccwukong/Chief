import { useCallback, useEffect, useState } from "react";
import { api, get } from "./api";
import { AsyncButton, ErrorBox, TrashButton, useDraft } from "./ui";
import { Card } from "./components/ui/card";
import { Input } from "./components/ui/input";
import { Textarea } from "./components/ui/textarea";

interface Note { id: number; text: string; run_id: number | null }

/** What a workflow is told to remember (26.8). Said in a conversation or typed here; every later run is given it. */
export function WorkflowNotes({ workflow, learns }: { workflow: string; learns: boolean }) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [text, setText] = useDraft(`workflow-note:${workflow}`, "");
  const [error, setError] = useState<string | null>(null);
  const at = `/api/workflows/${encodeURIComponent(workflow)}/notes`;
  const load = useCallback(() => get<Note[]>(at).then(setNotes).catch((e) => setError(e.message)), [at]);
  useEffect(() => {
    void load();
    window.addEventListener("chief:notes", load);
    return () => window.removeEventListener("chief:notes", load);
  }, [load]);
  const does = async (what: () => Promise<unknown>) => { try { await what(); setError(null); await load(); } catch (e: any) { setError(e.message); } };
  const add = () => does(async () => { await api("POST", at, { text }); setText(""); });

  return (
    <Card className="mb-5" data-testid="workflow-notes">
      <h2 className="mb-2 text-sm font-semibold text-slate-700">What it remembers</h2>
      <ErrorBox error={error} testid="workflow-notes-error" />
      {notes?.length === 0 && <p className="mb-2 text-sm text-slate-600" data-testid="workflow-notes-empty">Nothing yet. Say it above or on a run, for example “next time, leave out the closed tickets”, and every later run is told.</p>}
      {!!notes?.length && (
        <ul className="mb-2 space-y-1.5">
          {notes.map((n) => (
            <li key={n.id} className="flex items-start gap-2" data-testid={`workflow-note-${n.id}`}>
              <NoteText key={n.text} note={n} onChange={(t) => void does(() => api("PATCH", `/api/notes/${n.id}`, { text: t }))} />
              <TrashButton testid={`workflow-note-remove-${n.id}`} size="sm" label="Forget this" title="Forget this. Later runs are no longer told" onClick={() => void does(() => api("DELETE", `/api/notes/${n.id}`))} />
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <Input data-testid="workflow-note-new" aria-label="Something to remember" placeholder="Something to remember" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) { e.preventDefault(); void add(); } }} />
        <AsyncButton variant="outline" data-testid="workflow-note-add" disabled={!text.trim()} onClick={add}>Add</AsyncButton>
      </div>
      {learns && <p className="mt-2 text-xs text-slate-500" data-testid="workflow-learns">It also learns from its last three runs, which costs one short agent call after each. That is set on its <a className="text-primary underline" href={`#/designer/${encodeURIComponent(workflow)}`}>canvas</a>, on the Workflow tab.</p>}
    </Card>
  );
}

/** Edited in place, kept when the field is left. Emptied, it goes back to what it was: the bin removes it. */
function NoteText({ note, onChange }: { note: Note; onChange: (text: string) => void }) {
  const [text, setText] = useState(note.text);
  return (
    <Textarea data-testid={`workflow-note-text-${note.id}`} aria-label="A note" rows={1} className="min-h-9 flex-1 resize-none text-sm [field-sizing:content]" value={text} onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
      onBlur={() => { const t = text.trim(); if (!t) setText(note.text); else if (t !== note.text) onChange(t); }} />
  );
}
