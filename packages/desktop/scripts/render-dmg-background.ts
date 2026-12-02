// Draws the committed `assets/dmg-background.png` from `assets/dmg-background.html` (dev tool, not a build step).
// The PNG must be exactly the window's size (600×400, `WINDOW` in build.ts) at 1×: Finder draws it at
// 72 dpi point size, so a 2× image would be shown double-size and cropped.
//
//     npm run render:dmg-background --workspace desktop
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, "..", "assets");
const WINDOW = { width: 600, height: 400 };
const SCALE = 1;
// Must match build.ts; text must not sit under these icons.
const ICON = 128;
const CHIEF_AT = { x: 170, y: 190 };
const APPLICATIONS_AT = { x: 460, y: 190 };
const iconRects = [CHIEF_AT, APPLICATIONS_AT].map((c) => ({
  left: c.x - ICON / 2, top: c.y - ICON / 2, right: c.x + ICON / 2, bottom: c.y + ICON / 2,
}));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: WINDOW,
    deviceScaleFactor: SCALE,
    colorScheme: "light",
  });
  await page.setContent(readFileSync(join(assets, "dmg-background.html"), "utf8"), { waitUntil: "load" });
  const out = join(assets, "dmg-background.png");
  await page.screenshot({ path: out, fullPage: false });

  const box = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  if (box.w !== WINDOW.width || box.h !== WINDOW.height) {
    throw new Error(`the mock is ${box.w}×${box.h}, but the installer window is ${WINDOW.width}×${WINDOW.height}`);
  }

  // The text must stay inside the window and clear of the icons.
  for (const sel of [".hint", ".arrow"]) {
    const r = await page.locator(sel).boundingBox();
    if (!r) throw new Error(`${sel} is not on the page`);
    if (r.x < 0 || r.y < 0 || r.x + r.width > WINDOW.width || r.y + r.height > WINDOW.height) {
      throw new Error(`${sel} runs off the ${WINDOW.width}×${WINDOW.height} window: ${JSON.stringify(r)}`);
    }
    const hit = iconRects.find((i) => r.x < i.right && r.x + r.width > i.left && r.y < i.bottom && r.y + r.height > i.top);
    if (hit) throw new Error(`${sel} is drawn under an icon Finder puts at ${JSON.stringify(hit)}: ${JSON.stringify(r)}`);
  }
  console.log(`wrote ${out} (${WINDOW.width * SCALE}×${WINDOW.height * SCALE})`);
} finally {
  await browser.close();
}
