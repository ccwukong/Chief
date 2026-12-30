/** A workflow's steps as sentences (25.7), for the pages that explain a workflow rather than edit it. */
import { humanise } from "./reading";
import { describeInputsOf } from "./run-inputs";

export interface StepWords {
  id: string;
  /** Who acts: an agent, the person, or Chief itself. */
  who: "agent" | "you" | "chief";
  text: string;
  notes: string[];
  inner: StepWords[];
}

const LIMIT = 170;
const last = (path: string) => humanise(path.split(".").filter((p) => p !== "output").pop() ?? path).toLowerCase();

/** `{{…}}` in words, so a sentence never shows a placeholder. */
function plain(text: string, labels: Map<string, string>): string {
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, ref: string) => {
    const [root, ...rest] = ref.split(".");
    if (root === "inputs") return labels.get(rest.join(".")) ?? last(ref);
    if (root === "nodes") return rest.slice(1).filter((p) => p !== "output").length ? `the ${last(ref)} from ${rest[0]}` : `the result of ${rest[0]}`;
    return `the ${last(ref)}`;
  }).replace(/<fake>[\s\S]*?<\/fake>/g, "").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim();
}

function sentence(text: unknown, labels: Map<string, string>): string {
  const t = plain(String(text ?? ""), labels);
  const first = t.match(/^.{12,}?[.!?:](?=\s|$)/)?.[0] ?? t;
  const s = first.length > LIMIT ? `${first.slice(0, LIMIT).replace(/\s+\S*$/, "")}…` : first;
  // What a placeholder leaves behind: a word said twice ("the project project"), a sentence that stops at "from".
  return s.replace(/\b(\p{L}{3,}) \1\b/giu, "$1").replace(/[,\s]+(from|with|using|for|of|about|on|in|to)?\s*:$/i, ".").replace(/:$/, ".");
}

const ref = (v: unknown, labels: Map<string, string>) => (typeof v === "string" ? plain(v, labels) : "the list");
const time = (d: unknown) => String(d ?? "").replace(/^(\d+)(m|h|d|s)$/, (_, n, u) => `${n} ${({ s: "second", m: "minute", h: "hour", d: "day" } as Record<string, string>)[u]}${n === "1" ? "" : "s"}`);

function words(n: any, labels: Map<string, string>): StepWords {
  const label = typeof n.label === "string" && n.label.trim() ? n.label.trim() : null;
  const notes: string[] = [];
  if (n.when) notes.push("Skipped unless an earlier step calls for it.");
  if (n.irreversible) notes.push(n.confirm === false ? "Cannot be undone, and does not ask first." : "Cannot be undone, so you are asked first.");
  const base = { id: String(n.id ?? n.type), notes, inner: [] as StepWords[] };
  switch (n.type) {
    case "gate": {
      const about = label ?? sentence(n.message ?? n.prompt, labels);
      const verb = n.kind === "approve" ? "Asks you to approve" : n.kind === "select" ? "Asks you to choose" : "Asks you";
      return { ...base, who: "you", text: about ? `${verb}: ${about}` : `${verb}${n.kind === "approve" ? " before going on" : " what to do"}.` };
    }
    case "check": return { ...base, who: "chief", text: label ?? `Checks that “${String(n.command ?? "").split("\n")[0].slice(0, 80)}” succeeds.` };
    case "script": return { ...base, who: "chief", text: label ?? "Runs a small script." };
    case "for-each": return { ...base, who: "chief", text: label ?? `For each one in ${ref(n.over, labels)}:`, inner: n.node ? [words({ id: `${base.id}-each`, ...n.node }, labels)] : [] };
    case "loop": return { ...base, who: "chief", text: label ?? `Repeats until it is right, at most ${n["max-rounds"] ?? 5} times:`, inner: (n.nodes ?? []).map((x: any) => words(x, labels)) };
    case "wait": return { ...base, who: "chief", text: label ?? `Waits, looking again every ${time(n.every ?? "15m")}, for up to ${time(n.deadline)}:`, inner: n.check ? [words({ id: `${base.id}-check`, ...n.check }, labels)] : [] };
    case "workflow": return { ...base, who: "chief", text: label ?? `Runs the workflow ${ref(n.workflow, labels)}${n.detach ? " and does not wait for it" : ""}.` };
    default: return { ...base, who: "agent", text: label ?? (sentence(n.prompt, labels) || "Not written yet.") };
  }
}

/** In running order: a step comes after everything it waits for. */
export function stepsInWords(def: any): StepWords[] {
  const nodes: any[] = def?.nodes ?? [];
  const edges = (def?.edges ?? []).map((e: any) => (typeof e === "string" ? { from: e.split("->")[0].trim(), to: e.split("->")[1]?.trim() } : e));
  const labels = new Map(describeInputsOf(def).map((f) => [f.path, f.declared ? f.label.toLowerCase() : last(f.path)]));
  const done = new Set<string>(), out: any[] = [];
  while (out.length < nodes.length) {
    const next = nodes.find((n) => !done.has(n.id) && edges.every((e: any) => e.to !== n.id || done.has(e.from) || !nodes.some((x) => x.id === e.from)))
      ?? nodes.find((n) => !done.has(n.id));
    done.add(next.id);
    out.push(next);
  }
  return out.map((n) => words(n, labels));
}
