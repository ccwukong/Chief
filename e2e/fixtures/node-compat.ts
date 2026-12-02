/** `process.exit()` drops pending pipe writes; `exitAfterFlush` drains stdout and stderr first. */
import { writeSync } from "node:fs";

export const exitAfterFlush = async (code = 0): Promise<never> => {
  await new Promise<void>((r) => process.stdout.write("", () => r()));
  await new Promise<void>((r) => process.stderr.write("", () => r()));
  process.exit(code);
};

export const readStdin = async () => {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Synchronous exit; writes the message to stderr first. */
export const die = (code: number, message?: string): never => {
  if (message) { try { writeSync(2, message.endsWith("\n") ? message : message + "\n"); } catch { /* stderr closed */ } }
  process.exit(code);
};
