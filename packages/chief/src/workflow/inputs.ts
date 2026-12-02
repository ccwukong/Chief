/** Run inputs (`{{inputs.…}}`): a run's JSON object is laid over the workflow's `inputs:` defaults level by level. */
import { collectRefs, lookup } from "./template.ts";

export type Inputs = Record<string, unknown>;

const isObject = (v: unknown): v is Inputs => !!v && typeof v === "object" && !Array.isArray(v);

/** Objects merge level by level; anything else is replaced. */
export function mergeInputs(defaults: unknown, given: unknown): Inputs {
  const out: Inputs = isObject(defaults) ? { ...defaults } : {};
  if (!isObject(given)) return out;
  for (const [k, v] of Object.entries(given)) out[k] = isObject(v) && isObject(out[k]) ? mergeInputs(out[k], v) : v;
  return out;
}

/** Dotted paths of every `{{inputs.<path>}}`, each once, in order of first use. */
export function inputRefs(def: any): string[] {
  const seen = new Set<string>();
  for (const n of def?.nodes ?? []) {
    let refs: ReturnType<typeof collectRefs>;
    try { refs = collectRefs(n); } catch { continue; }
    for (const r of refs) if (r.path[0] === "inputs" && r.path.length > 1) seen.add(r.path.slice(1).join("."));
  }
  return [...seen];
}

export interface InputRef { path: string; has_default: boolean; default?: unknown }

/** The ask gate's field types plus `number`, and `json` for a value no field expresses (15.119). */
export type FieldType = "text" | "long-text" | "number" | "choose-one" | "choose-many" | "yes-no" | "json";

/** Declared by the workflow, or inferred from the prompts and the default when undeclared. */
export interface InputField extends InputRef {
  label: string;
  type: FieldType;
  required: boolean;
  declared: boolean;
  description?: string;
  options?: { label: string; value: unknown; detail?: string }[];
}

export function inferFieldType(value: unknown, has: boolean): FieldType {
  if (!has) return "text";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "yes-no";
  if (value && typeof value === "object") return "json";
  // Prose gets a multi-line field.
  if (typeof value === "string" && (/[\r\n]/.test(value) || value.length > 80)) return "long-text";
  return "text";
}

export function declaredFields(def: any): any[] {
  const list = def?.["input-fields"];
  return Array.isArray(list) ? list : [];
}

/** Describes, does not restrict: a run's inputs stay one free-form JSON object. A declaration wins for label, type and required. */
export function describeInputs(def: any): InputField[] {
  const given = new Map<string, any>(declaredFields(def).map((f: any) => [f.path, f]));
  const out: InputField[] = [];
  for (const path of inputRefs(def)) {
    const r = lookup(def?.inputs ?? {}, path.split("."));
    const base = r.found ? { path, has_default: true, default: r.value } : { path, has_default: false };
    const d = given.get(path);
    if (d) {
      given.delete(path);
      out.push({ ...base, label: d.label, type: d.type, required: !!d.required, declared: true, ...(d.description ? { description: d.description } : {}), ...(d.options ? { options: d.options } : {}) });
    } else {
      const type = inferFieldType(base.default, base.has_default);
      out.push({ ...base, label: path, type, required: false, declared: false });
    }
  }
  // Declared but never read: still asked for.
  for (const d of given.values()) {
    const r = lookup(def?.inputs ?? {}, d.path.split("."));
    const base = r.found ? { path: d.path, has_default: true, default: r.value } : { path: d.path, has_default: false };
    out.push({ ...base, label: d.label, type: d.type, required: !!d.required, declared: true, ...(d.description ? { description: d.description } : {}), ...(d.options ? { options: d.options } : {}) });
  }
  return out;
}

/** Required declared fields with no value; an empty text counts as no value. */
export function missingRequired(def: any, given: unknown): InputField[] {
  return describeInputs(def).filter((f) => {
    if (!f.declared || !f.required) return false;
    const r = lookup(given ?? {}, f.path.split("."));
    return !r.found || r.value == null || r.value === "";
  });
}

export function requiredFieldsMessage(what: string, fields: InputField[]): string {
  const list = fields.map((f) => `“${f.label}” (inputs.${f.path})`).join(", ");
  return `cannot ${what}: ${fields.length === 1 ? "a required input has" : "required inputs have"} no value: ${list}. Give ${fields.length === 1 ? "it" : "them"} when starting the run (--input ${fields[0].path}=… or in the inputs), or give the field a default in the workflow's inputs`;
}

/** `inputs` must already be merged over the defaults. */
export function missingInputs(def: any, inputs: unknown): string[] {
  return inputRefs(def).filter((path) => !lookup(inputs, path.split(".")).found);
}

/** Whether `given` itself answers `path`: a workflow default does not count; `0` and `false` do; an empty text does not. */
export function inputAnswered(given: unknown, path: string): boolean {
  const r = lookup(given ?? {}, path.split("."));
  return r.found && r.value !== "" && r.value != null;
}

export function unansweredInputs(def: any, given: unknown): InputField[] {
  return describeInputs(def).filter((f) => !inputAnswered(given, f.path));
}

export function unansweredInputsMessage(what: string, fields: InputField[]): string {
  const list = fields.map((f) => `“${f.label}” (inputs.${f.path})`).join(", ");
  const one = fields.length === 1;
  return `cannot ${what}: ${one ? "a field still has" : "fields still have"} no value in this input data set: ${list}. Fill ${one ? "it" : "them"} in before starting. The workflow's own default is not a value this set has prepared`;
}

/** Dotted paths in `inputs` ending in the same name as `path`: where a missing value was likely meant to be. */
export function similarInputs(inputs: unknown, path: string): string[] {
  const name = path.split(".").pop()!;
  const found: string[] = [];
  const walk = (v: unknown, at: string[]) => {
    if (!isObject(v)) return;
    for (const [k, child] of Object.entries(v)) { if (k === name) found.push([...at, k].join(".")); walk(child, [...at, k]); }
  };
  walk(inputs, []);
  return found.filter((f) => f !== path);
}

export function missingInputsMessage(what: string, missing: string[], inputs?: unknown): string {
  const list = missing.map((m) => { const near = similarInputs(inputs, m); return `inputs.${m}${near.length ? ` (the inputs have ${near.map((n) => `inputs.${n}`).join(", ")}: write {{inputs.${near[0]}}} in the prompt, or move the value)` : ""}`; }).join(", ");
  const first = missing[0];
  return `cannot ${what}: ${missing.length === 1 ? "an input it uses has" : "inputs it uses have"} no value: ${list}. Give ${missing.length === 1 ? "it" : "them"} when starting the run (--input ${first}=… or in the inputs JSON), or set it in the workflow's inputs (the Workflow tab of the designer, \`inputs\` in the YAML)`;
}

/** Creates intermediate objects as needed. */
export function setInputPath(inputs: Inputs, dotted: string, value: unknown): Inputs {
  const segs = dotted.split(".").filter(Boolean);
  if (!segs.length) throw new Error("an input needs a name");
  let cur: Inputs = inputs;
  for (const seg of segs.slice(0, -1)) {
    if (!isObject(cur[seg])) cur[seg] = {};
    cur = cur[seg] as Inputs;
  }
  cur[segs[segs.length - 1]] = value;
  return inputs;
}
