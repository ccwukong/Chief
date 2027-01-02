/** A question for the conversation on a run's page, which takes it and answers there. */
let queued: string | null = null;

/** A question already in flight is left in the box instead. */
export function askHere(question: string) {
  const q = question.trim();
  if (!q) return;
  queued = q;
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

/** What a failed run asks by itself: to be told, not to be changed. */
export function whatWentWrong(runId: number, errors: { label: string; text: string }[]): string {
  return [
    `Run #${runId} failed. Say what went wrong and the one thing to do next, in at most four short sentences and plain language: the reader does not have an engineering background. Change nothing and send no blocks.`,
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
