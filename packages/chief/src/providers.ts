/**
 * Providers (15.14): detects the agent CLIs. A detected path is written only when the field is empty or
 * its path is gone; the switch defaults on when found and is never changed once a person sets it.
 */
import { existsSync } from "node:fs";
import { ADAPTER_NAMES, adapterBin, adapterFromEnv, getAdapterByBin } from "./adapters/index.ts";
import type { Store } from "./store/store.ts";
import { which } from "./util/proc.ts";

const foundLast = (store: Store): string[] => store.getSetting<string[]>("providers.found", []);

/** What to look up on PATH when the stored path has gone. */
const BARE_BIN: Record<string, string> = { "claude-code": "claude", codex: "codex", "grok-build": "grok", antigravity: "agy", opencode: "opencode", hermes: "hermes" };

export interface ProviderState {
  name: string;
  /** The Settings switch; an absent setting means "on when found". */
  enabled: boolean;
  /** Set by a person, so detection must not change it. */
  chosen: boolean;
  found: boolean;
  /** Detected or typed; null when nothing was found. */
  path: string | null;
  version: string | null;
  ok: boolean;
  note?: string;
}

/**
 * Three distinct questions (15.19): chosen off = a person's switch; located = on this machine now (path
 * lookup, no spawn; gates running a step); found = detection got a version at the last check.
 */
export const providerChosenOff = (store: Store, name: string): boolean =>
  store.getSetting<boolean>(`${name}.chosen`, false) && !store.getSetting<boolean>(`${name}.enabled`, false);

/** Path check only; nothing is spawned. */
export function providerLocated(store: Store, name: string): boolean {
  const bin = adapterBin(store, name);
  return existsSync(bin) || !!which(bin);
}

export const providerFound = (store: Store, name: string): boolean => foundLast(store).includes(name);

export const enabledProviders = (store: Store): string[] => ADAPTER_NAMES.filter((n) => !providerChosenOff(store, n));

/** `persist` writes the findings as settings; a read-only caller passes false. */
export async function detectProviders(store: Store, persist = true): Promise<ProviderState[]> {
  const out: ProviderState[] = [];
  for (const name of ADAPTER_NAMES) {
    // `.chosen` is set only when a person moves the switch.
    const chosen = store.getSetting<boolean>(`${name}.chosen`, false);
    const storedPath = store.getSetting<string | null>(`${name}.path`, null);
    // A stored path that no longer exists is re-detected on PATH.
    const stale = !!storedPath && !existsSync(storedPath);
    let info: { found: boolean; path: string | null; version: string | null; ok: boolean; note?: string };
    try {
      info = await getAdapterByBin(name, stale ? BARE_BIN[name] : adapterBin(store, name)).info();
    } catch {
      info = { found: false, path: null, version: null, ok: false, note: "adapter not available" };
    }
    const detected = info.found ? info.path : null;
    // A typed path is shown even when missing; detection replaces it only with a real one.
    const path = detected ?? storedPath;
    const enabled = chosen ? store.getSetting<boolean>(`${name}.enabled`, false) : info.found || providerLocated(store, name);
    if (persist && detected && detected !== storedPath && !adapterFromEnv(name)) {
      // A path from CHIEF_<ADAPTER>_BIN is not persisted: it belongs to the process that set it.
      store.setSetting(`${name}.path`, detected);
    }
    out.push({
      name,
      enabled,
      chosen,
      found: info.found || (!!path && existsSync(path)),
      path: path ?? (info.found ? adapterBin(store, name) : null),
      version: info.version,
      ok: info.ok,
      note: info.note,
    });
  }
  // Lets /api/meta tell "nothing installed" from "all switched off" without spawning (15.15).
  if (persist) store.setSetting("providers.found", out.filter((p) => p.found).map((p) => p.name));
  return out;
}
