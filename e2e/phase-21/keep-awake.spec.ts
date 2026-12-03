import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Chief, type Server } from "../helpers";

/** 21.6: Keep computer awake, opt in: the server holds `caffeinate -i -w <its pid>` while the setting is on. */
test.skip(process.platform !== "darwin", "caffeinate is macOS only");

const POLL = { CHIEF_KEEP_AWAKE_POLL_MS: "300" };
const state = async (srv: Server) => (await srv.api("GET", "/api/keep-awake")).body;
/** The command line of a live process, or null once it has gone. */
function args(pid: number): string | null {
  try { return execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" }).trim() || null; } catch { return null; }
}
const gone = (chief: Chief, pid: number) => chief.until(() => args(pid) === null, 10_000);

test("E21.6-1 keep-awake holds caffeinate for the server's life, follows the setting, and says why when it cannot", async ({ chief }) => {
  let srv = await chief.serve({ env: POLL });
  try {
    expect(await state(srv)).toEqual({ on: false, holding: false, pid: null, available: true, reason: null });

    expect((await srv.api("PUT", "/api/settings", { "keep-awake": true })).status).toBe(200);
    const on = await state(srv);
    expect(on).toMatchObject({ on: true, holding: true, available: true, reason: null });
    expect(args(on.pid)).toBe(`/usr/bin/caffeinate -i -w ${srv.proc.pid}`);

    expect((await srv.api("PUT", "/api/settings", { "keep-awake": false })).status).toBe(200);
    expect(await state(srv)).toMatchObject({ on: false, holding: false, pid: null });
    await gone(chief, on.pid);

    const bad = await srv.api("PUT", "/api/settings", { "keep-awake": "yes" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("keep-awake must be true or false");

    // A change made in the terminal is picked up by the next check.
    expect(chief.run(["settings", "set", "keep-awake", "true"]).code).toBe(0);
    const fromCli = await chief.until(async () => { const s = await state(srv); return s.holding ? s : null; });
    // A caffeinate that was killed is started again, with a new pid.
    process.kill(fromCli.pid, "SIGKILL");
    const again = await chief.until(async () => { const s = await state(srv); return s.holding && s.pid !== fromCli.pid ? s : null; });
    expect(args(again.pid)).toBe(`/usr/bin/caffeinate -i -w ${srv.proc.pid}`);

    // Stopping the server ends caffeinate; the setting is kept, so the next server holds again.
    await srv.stop();
    await gone(chief, again.pid);
    srv = await chief.serve({ env: POLL });
    const restarted = await chief.until(async () => { const s = await state(srv); return s.holding ? s : null; });
    expect(args(restarted.pid)).toBe(`/usr/bin/caffeinate -i -w ${srv.proc.pid}`);
    expect(srv.output()).toContain("keeping this Mac awake while Chief runs");
  } finally { await srv.stop(); }

  // Without caffeinate the state says why, and turning it on is refused with that reason.
  chief.run(["settings", "set", "keep-awake", "false"]);
  const missing = join(chief.dir, "no-caffeinate");
  srv = await chief.serve({ env: { ...POLL, CHIEF_CAFFEINATE: missing } });
  try {
    expect(await state(srv)).toMatchObject({ on: false, holding: false, available: false, reason: `caffeinate is missing: there is no ${missing}` });
    const refused = await srv.api("PUT", "/api/settings", { "keep-awake": true });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe(`caffeinate is missing: there is no ${missing}`);
    expect((await srv.api("GET", "/api/settings")).body["keep-awake"]).toBe(false);
  } finally { await srv.stop(); }
});

test("E21.6-2 Settings › General: Keep computer awake is off by default and saves itself", async ({ chief, page }) => {
  const srv = await chief.serve();
  const tid = (id: string) => page.getByTestId(id);
  try {
    await page.goto(`${srv.url}/#/settings`);
    await expect(tid("setting-keep-awake")).not.toBeChecked();
    await expect(tid("keep-awake-hint")).toContainText("Closing a laptop's lid still puts it to sleep");
    await expect(tid("keep-awake-hint")).toContainText("Catch up if missed");
    await expect(tid("keep-awake-status")).toHaveAttribute("data-holding", "false");

    await tid("setting-keep-awake").click();
    await expect(tid("setting-keep-awake")).toBeChecked();
    await expect.poll(async () => (await srv.api("GET", "/api/settings")).body["keep-awake"]).toBe(true);
    await expect(tid("keep-awake-status")).toHaveText("Keeping this Mac awake now.");
    const { pid } = await state(srv);
    expect(args(pid)).toContain("caffeinate -i -w");

    await tid("setting-keep-awake").click();
    await expect(tid("setting-keep-awake")).not.toBeChecked();
    await expect.poll(async () => (await srv.api("GET", "/api/settings")).body["keep-awake"]).toBe(false);
    await expect(tid("keep-awake-status")).toHaveAttribute("data-holding", "false");
    await gone(chief, pid);
    await expect(page.getByRole("button", { name: /^save$/i })).toHaveCount(0);
  } finally { await srv.stop(); }
});
