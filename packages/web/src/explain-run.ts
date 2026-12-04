/** A question waiting for the chief bot panel. The panel sends it once it is open. */
let queued: string | null = null;

/** Opens chief bot and sends the question. A question already in flight is left in the box instead. */
export function sendToChiefBot(question: string) {
  const q = question.trim();
  if (!q) return;
  queued = q;
  window.dispatchEvent(new CustomEvent("chief:open-assistant"));
  window.dispatchEvent(new CustomEvent("chief:explain"));
}

/** The question the panel should send, once. */
export function takeChiefQuestion(): string | null {
  const q = queued;
  queued = null;
  return q;
}

const CLIP = 4_000;
const clip = (s: string) => (s.length > CLIP ? `${s.slice(0, CLIP)}\n…[${s.length - CLIP} more characters]` : s);

/** Every error on a run, in the words the button sends. */
export function explainRunQuestion(runId: number, errors: { label: string; text: string }[]): string {
  return [
    `These errors came up in run #${runId}. Explain them in plain language — I do not have an engineering background — and fix any failed step you can.`,
    "",
    ...errors.map((e) => `- ${e.label}: ${clip(e.text)}`),
  ].join("\n");
}

/** One failed step, for the button on that step. */
export function explainStepQuestion(runId: number, step: string, error: string): string {
  return [
    `Step "${step}" of run #${runId} failed. Explain it in plain language — I do not have an engineering background — then fix the step if you can.`,
    "",
    clip(error),
  ].join("\n");
}
