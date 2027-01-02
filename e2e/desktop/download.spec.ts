import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./helpers";
import { downloadPage, downloadScript } from "../../packages/desktop/src/download-page.ts";
import { downloadState } from "../../packages/desktop/src/update.ts";

/** 26.17: an update's download is shown while it happens. */
const text = (id: string) => `[data-testid="${id}"]`;

test("E26.17-1 the download window says how far it is, how much there is and how long it will take", async ({ page }) => {
  expect(downloadState("1.2.3", 0, null, 0)).toEqual({ title: "Downloading Chief 1.2.3", detail: "Connecting to GitHub…", percent: null });
  expect(downloadState("1.2.3", 5_000_000, null, 2000).detail).toBe("5.0 MB so far");
  expect(downloadState("1.2.3", 26_000_000, 130_000_000, 500).detail, "too early to say").toBe("20% · 26 of 130 MB");
  expect(downloadState("1.2.3", 26_000_000, 130_000_000, 2000).detail).toBe("20% · 26 of 130 MB · 8 s left");
  expect(downloadState("1.2.3", 13_000_000, 130_000_000, 20_000).detail).toBe("10% · 13 of 130 MB · 3 min left");
  expect(downloadState("1.2.3", 130_000_000, 130_000_000, 9000)).toMatchObject({ percent: 100, detail: "100% · 130 of 130 MB" });

  await page.setViewportSize({ width: 420, height: 116 });
  await page.goto(downloadPage());
  const bar = page.locator(text("download-bar"));
  await expect(bar).not.toHaveAttribute("aria-valuenow", /./);
  await page.evaluate(downloadScript(downloadState("1.2.3", 65_000_000, 130_000_000, 4000)));
  await expect(page.locator(text("download-title"))).toHaveText("Downloading Chief 1.2.3");
  await expect(page.locator(text("download-detail"))).toHaveText("50% · 65 of 130 MB · 4 s left");
  await expect(bar).toHaveAttribute("aria-valuenow", "50");
  expect(await bar.evaluate((b) => b.firstElementChild!.getBoundingClientRect().width / b.getBoundingClientRect().width)).toBeCloseTo(0.5, 1);
  expect(await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]), "nothing is cut off").toEqual([0, 0]);
});

test("E26.17-2 Download and Open shows the window until the installer opens, and Cancel stops it", async ({ desktop }) => {
  test.setTimeout(180_000);
  const size = 4_000_000, name = "chief-99.0.0-apple-silicon.dmg";
  let open = true, finish = false;
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (req.url === "/releases") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify([{ tag_name: "v99.0.0", assets: [{ name, browser_download_url: `${base}/dmg` }] }])); return; }
    // Half at once, and the rest when the case says so.
    res.writeHead(200, { "content-length": String(size) });
    res.write(Buffer.alloc(size / 2));
    const t = setInterval(() => { if (finish) { clearInterval(t); res.end(Buffer.alloc(size / 2)); } }, 50);
    open = true;
    res.on("close", () => { clearInterval(t); open = false; });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  try {
    const d = await desktop.launch({ env: { CHIEF_NO_UPDATE_CHECK: "1", CHIEF_UPDATE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/releases` } });
    const downloads = desktop.root;
    await d.app.evaluate(({ app, dialog, shell }, dir) => {
      app.setPath("downloads", dir);
      (dialog as any).showMessageBox = async () => ({ response: 0 });
      (shell as any).openPath = async (p: string) => { (globalThis as any).opened = p; return ""; };
    }, downloads);
    const begin = async () => {
      const shown = d.app.waitForEvent("window");
      await d.app.evaluate(({ Menu }) => { Menu.getApplicationMenu()!.items[0].submenu!.items.find((i) => i.label === "Check for Updates…")!.click(); });
      return shown;
    };

    const first = await begin();
    await expect(first.locator(text("download-title"))).toHaveText("Downloading Chief 99.0.0");
    await expect(first.locator(text("download-bar"))).toHaveAttribute("aria-valuenow", "50");
    const closed = first.waitForEvent("close");
    await first.locator(text("download-cancel")).click().catch(() => { /* the window closes under the click */ });
    await closed;
    await expect.poll(() => open).toBe(false);
    await expect.poll(() => d.log()).toContain("download of Chief 99.0.0 cancelled");
    expect(existsSync(join(downloads, name)), "nothing half downloaded is left").toBe(false);

    const second = await begin();
    await expect(second.locator(text("download-bar"))).toHaveAttribute("aria-valuenow", "50");
    const gone = second.waitForEvent("close");
    finish = true;
    await gone;
    await expect.poll(() => d.app.evaluate(() => (globalThis as any).opened)).toBe(join(downloads, name));
    expect(readFileSync(join(downloads, name)).byteLength).toBe(size);
  } finally { await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }); }
});
