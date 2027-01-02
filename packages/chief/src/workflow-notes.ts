import { EngineError } from "./engine/engine.ts";
import type { Store } from "./store/store.ts";
import type { WorkflowNote } from "./store/types.ts";

/** What a workflow is told to remember (26.8): kept for that workflow only, and given to every later run of it. */

export const NOTE_LIMIT = 1000;

const clean = (text: unknown): string => {
  if (typeof text !== "string" || !text.trim()) throw new EngineError("a note needs its text");
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length > NOTE_LIMIT) throw new EngineError(`a note is at most ${NOTE_LIMIT} characters; this one has ${one.length}`);
  return one;
};
const workflowFor = (store: Store, name: string) => {
  const wf = store.getWorkflow(name);
  if (!wf) throw new EngineError(`workflow "${name}" not found`);
  return wf.name;
};

/** The same text is kept once. */
export function addNote(store: Store, workflow: string, text: unknown, runId: number | null = null): WorkflowNote {
  const name = workflowFor(store, workflow), note = clean(text);
  return store.workflowNotes(name).find((n) => n.text === note) ?? store.insertNote(name, note, runId);
}

export function changeNote(store: Store, id: number, text: unknown): WorkflowNote {
  if (!store.note(id)) throw new EngineError(`note ${id} not found`);
  store.updateNote(id, clean(text));
  return store.note(id)!;
}

/** A block the bot sends when the person says how they want it from now on. */
export interface RememberRequest { workflow?: string; id?: number; note?: string; forget?: boolean }

/** What was done; `before` is what Undo puts back. */
export interface RememberChange { action: "added" | "changed" | "forgot"; id: number; workflow: string; text: string; before: string | null }

export function readRememberBlock(json: string): { remember?: RememberRequest; error?: string } {
  let v: any;
  try { v = JSON.parse(json); } catch (e: any) { return { error: `the chief-remember block is not valid JSON: ${e.message}` }; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "the chief-remember block must hold one JSON object" };
  if (v.id !== undefined && !(Number.isInteger(v.id) && v.id > 0)) return { error: "`id` must be the number of a note in the list" };
  if (v.forget === true && v.id === undefined) return { error: "forgetting a note needs its `id`, as shown in the list" };
  if (v.forget !== true && (typeof v.note !== "string" || !v.note.trim())) return { error: "a chief-remember block needs `note`: what to remember, as one sentence" };
  return { remember: { ...(typeof v.workflow === "string" && v.workflow.trim() ? { workflow: v.workflow.trim() } : {}), ...(v.id !== undefined ? { id: v.id } : {}), ...(v.forget === true ? { forget: true } : { note: v.note }) } };
}

/** Checks, and writes unless `dry`. `here` is the workflow the conversation is about. */
export function remember(store: Store, r: RememberRequest, here: string | null, runId: number | null, dry = false): RememberChange {
  if (r.id !== undefined) {
    const row = store.note(r.id);
    const target = r.workflow ?? here;
    if (!row || (target && row.workflow !== target)) throw new EngineError(`note ${r.id} is not one of the notes of ${target ? `"${target}"` : "a workflow in the list"}`);
    const text = r.forget ? row.text : clean(r.note);
    if (!dry) { if (r.forget) store.deleteNote(row.id); else store.updateNote(row.id, text); }
    return { action: r.forget ? "forgot" : "changed", id: row.id, workflow: row.workflow, text, before: row.text };
  }
  const target = r.workflow ?? here;
  if (!target) throw new EngineError("say which workflow should remember this, by its name");
  const name = workflowFor(store, target), text = clean(r.note);
  return { action: "added", id: dry ? 0 : addNote(store, name, text, runId).id, workflow: name, text, before: null };
}
