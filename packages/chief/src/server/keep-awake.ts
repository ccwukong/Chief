import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { EngineError } from "../engine/engine.ts";
import { log } from "../log.ts";
import type { Store } from "../store/store.ts";

/**
 * 21.6: Keep computer awake, opt in (setting `keep-awake`, off by default). While it is on and this server runs,
 * `caffeinate -i` holds macOS's prevent-idle-sleep assertion, so schedules fire and long runs are not frozen by idle
 * sleep. The screen may still turn off, and closing a laptop's lid still sleeps it: no assertion an app can hold stops
 * that. `-w <this pid>` ends caffeinate with the server, even after a crash, so nothing outlives Chief.
 *
 * `CHIEF_CAFFEINATE` replaces the program's path (tests only).
 */
export const KEEP_AWAKE = "keep-awake";

export interface KeepAwakeState { on: boolean; holding: boolean; pid: number | null; available: boolean; reason: string | null }

let child: ChildProcess | null = null;
/** Why the assertion is not held while the setting is on; cleared when it is held or switched off. */
let failure: string | null = null;

const program = () => process.env.CHIEF_CAFFEINATE || "/usr/bin/caffeinate";

function unavailable(): string | null {
  if (process.platform !== "darwin") return `Keep computer awake works on macOS only (it uses caffeinate), not on ${process.platform}`;
  // Not "not found": the API answers an error with those words as a 404.
  if (!existsSync(program())) return `caffeinate is missing: there is no ${program()}`;
  return null;
}

const wanted = (store: Store) => store.getSetting<unknown>(KEEP_AWAKE, false) === true;

function start() {
  const why = unavailable();
  if (why) {
    if (failure !== why) log(`not keeping this Mac awake: ${why}`);
    failure = why;
    return;
  }
  const c = spawn(program(), ["-i", "-w", String(process.pid)], { stdio: "ignore" });
  child = c;
  failure = null;
  const lost = (why: string) => {
    if (child !== c) return; // switched off, or already replaced
    child = null;
    failure = why;
    log(`no longer keeping this Mac awake: ${why}; trying again at the next check`);
  };
  c.once("error", (e) => lost(`caffeinate could not start: ${e.message}`));
  c.once("exit", (code, signal) => lost(`caffeinate stopped (${signal ?? `exit ${code}`})`));
  if (c.pid) log(`keeping this Mac awake while Chief runs (caffeinate pid ${c.pid}); closing a laptop's lid still sleeps it`);
}

function stop() {
  const c = child;
  child = null;
  failure = null;
  if (!c) return;
  c.kill("SIGTERM");
  log("no longer keeping this Mac awake: the setting is off");
}

/** Brings the assertion in line with the setting: holds it, lets it go, or starts a caffeinate that was lost. */
export function applyKeepAwake(store: Store): KeepAwakeState {
  const on = wanted(store);
  if (on && !child) start();
  else if (!on && (child || failure)) stop();
  return keepAwakeState(store);
}

export function keepAwakeState(store: Store): KeepAwakeState {
  const on = wanted(store);
  const why = unavailable();
  const holding = !!child?.pid;
  return { on, holding, pid: holding ? child!.pid! : null, available: !why, reason: holding ? null : on ? failure ?? why : why };
}

/** Refuses a value that is not a boolean, and turning it on where it cannot be held, before anything is stored. */
export function checkKeepAwake(value: unknown): void {
  if (typeof value !== "boolean") throw new EngineError(`${KEEP_AWAKE} must be true or false`);
  const why = value ? unavailable() : null;
  if (why) throw new EngineError(why);
}

/** Applies the setting now and then once a minute, so a change made with `chief settings set` takes effect. */
export function startKeepAwake(store: Store): void {
  applyKeepAwake(store);
  const every = Number(process.env.CHIEF_KEEP_AWAKE_POLL_MS) || 60_000;
  setInterval(() => applyKeepAwake(store), every).unref();
  // `-w` already ends caffeinate with this process; this only makes it prompt on a clean exit.
  process.once("exit", () => child?.kill("SIGTERM"));
}
