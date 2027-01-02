/** Which CLI and model answer on this machine, and the backup for one that does not (26.1, 26.2). */
import { ADAPTER_NAMES } from "./adapters/index.ts";
import type { Refusal } from "./agent-errors.ts";
import { providerChosenOff, providerLocated } from "./providers.ts";
import type { Store } from "./store/store.ts";

export interface ModelRef { agent: string; model: string | null }
export const sameModel = (a: ModelRef, b: ModelRef) => a.agent === b.agent && (a.model ?? null) === (b.model ?? null);

export const BACKUP_MODEL = "backup-model";

/** Throws with the reason when the setting would name something Chief cannot run. */
export function checkBackupSetting(v: unknown): void {
  if (v === null) return;
  const b = v as any;
  if (!b || typeof b !== "object" || !(ADAPTER_NAMES as readonly string[]).includes(b.agent)) throw new Error(`${BACKUP_MODEL} needs \`agent\`: one of ${ADAPTER_NAMES.join(", ")}`);
  if (b.model != null && (typeof b.model !== "string" || !/^[A-Za-z0-9._:/[\]-]{1,100}$/.test(b.model))) throw new Error(`${BACKUP_MODEL}: that is not a model name`);
}

/** The person's backup, when it can run here and is not the model it would stand in for. */
export function backupFor(store: Store, refused: ModelRef): ModelRef | null {
  const b = store.getSetting<ModelRef | null>(BACKUP_MODEL, null);
  if (!b?.agent || providerChosenOff(store, b.agent) || !providerLocated(store, b.agent)) return null;
  const to = { agent: b.agent, model: b.model || null };
  return sameModel(to, refused) ? null : to;
}

export interface ModelCheck { state: "ok" | "refused"; at: number; kind?: Refusal; error?: string }
const key = (m: ModelRef) => `model-check.${m.agent}.${m.model || "default"}`;

/** Kept by every step that runs, so a model in use is never asked again only to check it. */
export function noteModel(store: Store, m: ModelRef, refused?: { kind: Refusal; error: string }): void {
  store.setSetting(key(m), refused ? { state: "refused", at: Date.now(), kind: refused.kind, error: refused.error.slice(0, 500) } : { state: "ok", at: Date.now() });
}

/** An answer holds for a day. A refusal only for a minute: the person may have signed in or the limit may be over. */
export function knownModel(store: Store, m: ModelRef): ModelCheck | null {
  const c = store.getSetting<ModelCheck | null>(key(m), null);
  return c && Date.now() - c.at < (c.state === "ok" ? 24 * 60 : 1) * 60_000 ? c : null;
}
