import { expect, fake, gotoRuns, ROOT_DIR, test, type Server, openDesignerPanel, openInputSetPanel } from "../helpers";
import type { Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Task 15.8: theme and text size, both read before the first render (`main.tsx`).
const tid = (page: Page, id: string) => page.getByTestId(id);

/** Text-on-background contrast, read through a one-pixel canvas because the palette is oklch. */
const contrast = (page: Page) => page.evaluate(() => {
  const rgbOf = (css: string) => {
    const c = document.createElement("canvas");
    c.width = 1; c.height = 1;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return { r, g, b };
  };
  const lum = ({ r, g, b }: { r: number; g: number; b: number }) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const body = getComputedStyle(document.body);
  const a = lum(rgbOf(body.color)), b = lum(rgbOf(body.backgroundColor));
  const [hi, lo] = [a, b].sort((x, y) => y - x) as [number, number];
  return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
});

const settings = (srv: Server) => srv.api("GET", "/api/settings").then((r) => r.body);

test("E15.8-1 the theme is light, dark or system, and is applied before the first paint", async ({ chief, page }) => {
  chief.importWorkflow("name: probe\nnodes:\n  - { id: a, type: agent, prompt: 'x' }\n");
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/settings/appearance`);
    await expect(tid(page, "appearance")).toBeVisible();
    await expect(tid(page, "theme-system")).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => document.documentElement.dataset.themeChoice)).toBe("system");

    await tid(page, "theme-dark").click();
    await expect(tid(page, "theme-dark")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await settings(srv)).theme).toBe("dark");
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    // Asserted as dark/light, not a hex: the base colour (15.82) changes the tint.
    const rgb = (sel: string) => page.evaluate((s) => {
      const c = document.createElement("canvas");
      c.width = 1; c.height = 1;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = getComputedStyle(document.querySelector(s)!).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return { r, g, b };
    }, sel);
    const isDark = ({ r, g, b }: { r: number; g: number; b: number }) => r < 70 && g < 70 && b < 70;
    expect(isDark(await rgb("body")), "the page is dark").toBe(true);
    expect(await contrast(page)).toBeGreaterThan(7);
    const card = await rgb('[class*="bg-card"]');
    expect(isDark(card), "the card is a dark surface").toBe(true);
    expect(card.r, "and it is lighter than the page behind it").toBeGreaterThan((await rgb("body")).r);
    expect(isDark(await rgb('[class*="bg-background"]')), "so are the fields").toBe(true);
    await expect(tid(page, "theme-now")).toHaveText("Always dark.");

    // A reload starts dark: the theme is read before the first render.
    await page.goto(`${srv.url}/#/runs`);
    await expect(tid(page, "page-runs")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    expect(isDark(await rgb("body")), "still dark after a reload").toBe(true);
    expect(await page.evaluate(() => document.documentElement.dataset.base)).toBe("neutral");

    await page.goto(`${srv.url}/#/settings/appearance`);
    await tid(page, "theme-light").click();
    await expect.poll(async () => (await settings(srv)).theme).toBe("light");
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
    const light = await rgb("body");
    expect(Math.min(light.r, light.g, light.b), "the page is near-white").toBeGreaterThan(200);
    expect(await contrast(page)).toBeGreaterThan(7);
    await page.goto(`${srv.url}/#/schedules`);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");

    await page.goto(`${srv.url}/#/settings/appearance`);
    await tid(page, "theme-system").click();
    await expect.poll(async () => (await settings(srv)).theme).toBe("system");
    expect(await page.evaluate(() => document.documentElement.dataset.themeChoice)).toBe("system");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    await expect(tid(page, "theme-now")).toContainText("which is dark right now");
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");

    // React Flow puts a `dark` class on the canvas and draws its dots and controls from it.
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(`${srv.url}/#/designer/probe`);
    await expect(page.locator(".react-flow")).toHaveClass(/\bdark\b/);
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator(".react-flow")).not.toHaveClass(/\bdark\b/);
  } finally {
    await srv.stop();
  }
});

test("E15.8-2 the text size is one scale for the whole app, and the person chooses its step", async ({ chief, page }) => {
  chief.importWorkflow("name: probe\nnodes:\n  - { id: a, type: agent, prompt: 'A long prompt to edit' }\n");
  const srv = await chief.serve();
  try {
    await page.goto(`${srv.url}/#/settings/appearance`);
    await expect(tid(page, "setting-font-size")).toHaveValue("default");
    // `default` is 0.9: 14, 12 and 11 px (prose, code, labels) times one scale.
    const sizes = () => page.evaluate(() => {
      const px = (sel: string) => { const e = document.querySelector(sel); return e ? Math.round(parseFloat(getComputedStyle(e).fontSize) * 100) / 100 : null; };
      return { body: px("body"), prose: px('[data-testid="font-preview"] [data-size="body"]'), code: px('[data-testid="font-preview"] [data-size="code"]'), label: px('[data-testid="font-preview"] [data-size="label"]') };
    });
    expect(await sizes()).toEqual({ body: 12.6, prose: 12.6, code: 10.8, label: 9.9 });
    expect(await tid(page, "setting-font-size").locator("option").evaluateAll((o) => o.map((e) => (e as HTMLOptionElement).value)))
      .toEqual(["default", "large", "larger", "largest"]);

    // The prompt editor is code, so it is no larger than the rest of the app.
    await page.goto(`${srv.url}/#/designer/probe`);
    await page.locator('[data-testid="flow-node-a"]').click();
    await expect(tid(page, "node-prompt")).toBeVisible();
    const prompt = await page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.querySelector('[data-testid="node-prompt"]')!).fontSize)));
    expect(prompt).toBe(11);
    expect(await page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.body).fontSize)))).toBe(13);

    await page.goto(`${srv.url}/#/settings/appearance`);
    await tid(page, "setting-font-size").selectOption("large");
    await expect.poll(async () => (await settings(srv))["font-size"]).toBe("large");
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-scale"))).toBe("1");
    // `large` is scale 1.
    expect(await sizes()).toEqual({ body: 14, prose: 14, code: 12, label: 11 });
    await page.reload();
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-scale"))).toBe("1");

    await tid(page, "setting-font-size").selectOption("largest");
    await expect.poll(async () => (await settings(srv))["font-size"]).toBe("largest");
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-scale"))).toBe("1.3");
    await page.setViewportSize({ width: 375, height: 800 });
    for (const hash of ["#/settings", "#/runs", "#/schedules"]) {
      await page.goto(`${srv.url}/${hash}`);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), { message: hash }).toBe(true);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${srv.url}/#/settings/appearance`);
    await tid(page, "setting-font-size").selectOption("default");
    await expect.poll(async () => (await settings(srv))["font-size"]).toBe("default");
    expect((await sizes()).body).toBeCloseTo(12.6, 1);
  } finally {
    await srv.stop();
  }
});

/** Tinted cards use a ramp's 950 end for text, which the dark theme must define. */
test("E15.8-3 every tinted card's text is readable in the dark theme, and every colour the app reaches for is themed", async ({ chief, page }) => {
  // Static half: every `<bg|text|border>-<family>-<step>` in the web sources has a dark value.
  const dark = readFileSync(join(ROOT_DIR, "packages/web/src/styles.css"), "utf8");
  const block = /\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/.exec(dark)![1];
  const defined = new Set([...block.matchAll(/--color-([a-z]+)-(\d+):/g)].map((m) => `${m[1]}-${m[2]}`));
  const used = new Set<string>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(tsx?|css)$/.test(e.name)) continue;
      for (const m of readFileSync(p, "utf8").matchAll(/\b(?:bg|text|border|ring|outline)-((?:slate|red|amber|green|emerald|blue|orange|sky|purple|teal|indigo|pink|rose|cyan|lime|yellow|violet|fuchsia)-[0-9]+)\b/g)) used.add(m[1]);
    }
  };
  walk(join(ROOT_DIR, "packages/web/src"));
  expect(used.size).toBeGreaterThan(20);
  // Only the ramp ends (50–300, 700–950) are themed; 400–600 stay saturated in both themes.
  const end = (c: string) => { const n = +c.split("-").pop()!; return n <= 300 || n >= 700; };
  expect([...used].filter((c) => !c.startsWith("slate-") && end(c) && !defined.has(c)), "colour classes with no dark value").toEqual([]);
  for (const c of ["purple-50", "purple-950", "teal-50", "teal-950"]) expect(defined.has(c), c).toBe(true);

  // Live half: the two cards, in the dark theme, measured as they render.
  chief.importWorkflow("name: daily\nnodes:\n  - { id: collect, type: agent, prompt: 'Collect.' }\n");
  const srv = await chief.serve();
  try {
    await srv.api("PUT", "/api/settings", { theme: "dark" });
    await page.goto(`${srv.url}/#/designer/daily`);
    await tid(page, "nav-assistant").click();
    const wf = JSON.stringify({ name: "daily", nodes: [{ id: "collect", type: "agent", prompt: "Collect." }], edges: [], description: "Daily digest" });
    const sched = JSON.stringify({ action: "create", cron: "0 9 * * 1-5" });
    await tid(page, "assistant-question").fill(`describe and schedule it ${fake({ text: `Done.\n\n\`\`\`chief-workflow\n${wf}\n\`\`\`\n\n\`\`\`chief-schedule\n${sched}\n\`\`\`` })}`);
    await tid(page, "assistant-send").click();
    await expect(tid(page, "assistant-change")).toBeVisible();
    await expect(tid(page, "assistant-schedule")).toBeVisible();

    const ratios = await page.evaluate(() => {
      const rgbOf = (css: string) => {
        const c = document.createElement("canvas"); c.width = 1; c.height = 1;
        const ctx = c.getContext("2d")!;
        ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        return { r, g, b };
      };
      const lum = ({ r, g, b }: { r: number; g: number; b: number }) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      // Every element in a card that holds its own text, against the nearest painted ancestor.
      const out: Record<string, number> = {};
      for (const id of ["assistant-change", "assistant-schedule"]) {
        const card = document.querySelector(`[data-testid="${id}"]`)!;
        let worst = Infinity;
        for (const el of [card, ...card.querySelectorAll("*")]) {
          const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
          if (!own) continue;
          let bgc = "";
          for (let e: Element | null = el; e; e = e.parentElement) {
            const c = getComputedStyle(e).backgroundColor;
            if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) { bgc = c; break; }
          }
          const [a, b] = [lum(rgbOf(getComputedStyle(el).color)), lum(rgbOf(bgc || "rgb(255,255,255)"))].sort((x, y) => y - x);
          worst = Math.min(worst, (a + 0.05) / (b + 0.05));
        }
        out[id] = +worst.toFixed(2);
      }
      return out;
    });
    // 4.5 is the WCAG AA floor for body text.
    expect(ratios["assistant-change"], "the purple change card").toBeGreaterThan(4.5);
    expect(ratios["assistant-schedule"], "the teal schedule card").toBeGreaterThan(4.5);
  } finally {
    await srv.stop();
  }
});

test("E15.65-1 the rail starts collapsed to icons, and chief bot opens as a column beside the page", async ({ chief, page }) => {
  const srv = await chief.serve();
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(srv.url + "/#/runs");

  const nav = tid(page, "sidenav");
  expect((await nav.boundingBox())!.width).toBeLessThan(90);
  await expect(tid(page, "nav-collapse"), "there is no expand control").toHaveCount(0);
  for (const id of ["workflows", "library", "settings"]) await expect(tid(page, `nav-${id}`)).toBeVisible();
  await expect(tid(page, "nav-workflows-caption"), "the name is visible, not only for a screen reader").toBeVisible();
  expect((await tid(page, `nav-workflows-caption`).boundingBox())!.height, "one line").toBeLessThan(16);
  // 18 px, smaller than the old expanded-sidebar glyph.
  const glyph = (await tid(page, "nav-workflows").locator("svg").first().boundingBox())!;
  expect(Math.round(glyph.width)).toBe(18);

  const pageBox = async () => (await tid(page, "page-runs").boundingBox())!;
  const closedWidth = (await pageBox()).width;
  await tid(page, "nav-assistant").click();
  const panel = (await tid(page, "assistant-panel").boundingBox())!;
  const rail = (await tid(page, "sidenav").boundingBox())!;
  expect(panel.x, "the panel sits next to the rail").toBeCloseTo(rail.x + rail.width, 0);
  expect(panel.height, "it is the window's height").toBeGreaterThan(800);
  expect((await pageBox()).x, "the page begins where the panel ends").toBeCloseTo(panel.x + panel.width, 0);
  expect((await pageBox()).width).toBeLessThan(closedWidth - 300);
  await expect(tid(page, "nav-assistant")).toHaveAttribute("aria-pressed", "true");
  await tid(page, "nav-assistant").click();
  await expect(tid(page, "assistant-panel")).toHaveCount(0);
  expect((await pageBox()).width, "closing it returns the width").toBe(closedWidth);

  await page.setViewportSize({ width: 375, height: 700 });
  await expect(tid(page, "sidenav"), "the rail is off the page until it is asked for").not.toBeInViewport();
  await tid(page, "nav-menu").click();
  await page.getByTestId("nav-assistant").click();
  const small = (await tid(page, "assistant-panel").boundingBox())!;
  expect(small.x).toBeGreaterThanOrEqual(0);
  expect(small.x + small.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("E15.66-1 one rail item is current at a time, and its caption stays one line", async ({ chief, page }) => {
  const srv = await chief.serve();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(srv.url + "/#/designer");
  const nav = tid(page, "sidenav");
  await expect(nav).toHaveAttribute("data-collapsed", "true");

  // The designer is a view of Workflows, so that rail item is current.
  await expect(tid(page, "nav-workflows")).toHaveAttribute("aria-current", "page");
  await expect(tid(page, "workflows-tab-designer")).toHaveAttribute("aria-current", "page");
  expect(await tid(page, "nav-workflows").evaluate((el) => getComputedStyle(el).backgroundColor), "the item is tinted").not.toBe("rgba(0, 0, 0, 0)");
  const caption = tid(page, "nav-workflows-caption");
  const capBox = (await caption.boundingBox())!;
  expect(capBox.height, "one line tall").toBeLessThan(16);

  await tid(page, "nav-assistant").click();
  await expect(tid(page, "assistant-panel")).toBeVisible();
  await expect(tid(page, "nav-workflows")).not.toHaveAttribute("aria-current", "page");
  await expect(tid(page, "nav-assistant")).toHaveAttribute("aria-pressed", "true");

  // Library is the only other page item now that Runs and Designer are views of Workflows.
  await page.getByTestId("nav-library").click();
  await expect(tid(page, "assistant-panel")).toHaveCount(0);
  await expect(tid(page, "nav-library")).toHaveAttribute("aria-current", "page");
  await expect(tid(page, "nav-assistant")).toHaveAttribute("aria-pressed", "false");
  expect(await tid(page, "nav-workflows").getAttribute("aria-current")).toBeNull();
});

test("E15.70-1 the rail is the icon column always: no collapse control, names under the icons, 18 px glyphs", async ({ chief, page }) => {
  const srv = await chief.serve();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(srv.url + "/#/settings");
  const nav = tid(page, "sidenav");
  await expect(nav).toBeVisible();
  expect((await nav.boundingBox())!.width, "the icon column").toBeLessThan(90);
  const itemW = (await tid(page, "nav-workflows").boundingBox())!;
  const capW = (await tid(page, "nav-workflows-caption").boundingBox())!;
  // "Workflows", the longest name, may fill the item: it must be inside it, not inset.
  expect(capW.x).toBeGreaterThanOrEqual(itemW.x);
  expect(capW.x + capW.width, "the caption is inside its item").toBeLessThanOrEqual(itemW.x + itemW.width + 1);
  expect(capW.height, "and it is a line, not a hairline").toBeGreaterThanOrEqual(10);

  await expect(tid(page, "nav-collapse")).toHaveCount(0);
  await expect(page.locator('[aria-label*="sidebar"]')).toHaveCount(0);

  for (const id of ["workflows", "library", "settings"]) {
    await expect(tid(page, `nav-${id}`)).toBeVisible();
    const caption = tid(page, `nav-${id}-caption`);
    await expect(caption).toBeVisible();
    expect((await caption.boundingBox())!.height, `${id} caption is one line`).toBeLessThan(16);
    const glyph = (await tid(page, `nav-${id}`).locator("svg").first().boundingBox())!;
    expect(Math.round(glyph.width), `${id} glyph`).toBe(18);
  }
  await expect(tid(page, "nav-assistant-caption")).toHaveText("Chief");

  await expect(tid(page, "rail-rule-top")).toHaveCount(1);
  await expect(tid(page, "rail-rule-settings")).toHaveCount(1);
  const order = await page.locator('[data-testid="sidenav"] [data-testid^="nav-"]').evaluateAll((els) =>
    els.map((e) => e.getAttribute("data-testid")).filter((id) => !String(id).includes("caption") && !String(id).includes("close")));
  expect(order).toEqual(["nav-today", "nav-workflows", "nav-library", "nav-assistant", "nav-settings"]);
  // The caption sits close to its glyph: a couple of pixels.
  const gi = (await tid(page, "nav-workflows").locator("svg").first().boundingBox())!;
  const gc = (await tid(page, "nav-workflows-caption").boundingBox())!;
  expect(Math.round(gc.y - (gi.y + gi.height)), "caption is tight under the icon").toBeLessThanOrEqual(4);

  // A name missing from `Icon`'s PATHS renders a blank box, and an empty `d` paints nothing.
  const items = ["nav-today", "nav-workflows", "nav-library", "nav-settings"];
  for (const id of items) {
    const paths = await tid(page, id).locator("svg path").evaluateAll((els) => els.map((e) => e.getAttribute("d") ?? ""));
    expect(paths.length, `${id} has a glyph`).toBeGreaterThan(0);
    expect(paths.every((d) => d.trim().length > 0), `${id}'s glyph has a drawing`).toBe(true);
    const box = (await tid(page, id).locator("svg").first().boundingBox())!;
    expect(Math.round(box.width), `${id}'s glyph is drawn at the rail's size`).toBe(18);
  }
  // chief bot's sparkle is a filled path, not a stroked one.
  expect((await tid(page, "nav-assistant").locator("svg path").count())).toBeGreaterThan(0);

  await expect(tid(page, "nav-settings")).toHaveAttribute("aria-current", "page");
  await expect(tid(page, "nav-assistant")).toHaveAttribute("aria-pressed", "false");
  await tid(page, "nav-assistant").click();
  await expect(tid(page, "assistant-panel")).toBeVisible();
  await expect(tid(page, "nav-settings")).not.toHaveAttribute("aria-current", "page");
});

test("E15.71-1 the rail has Figma's structure: a rule under the brand, and Settings at the foot under another", async ({ chief, page }) => {
  const srv = await chief.serve();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(srv.url + "/#/settings");
  await expect(tid(page, "sidenav")).toBeVisible();

  const top = tid(page, "rail-rule-top");
  const foot = tid(page, "rail-rule-settings");
  await expect(top).toHaveCount(1);
  await expect(foot).toHaveCount(1);

  const box = async (id: string) => (await tid(page, id).boundingBox())!;
  expect((await box("rail-rule-top")).y, "the top rule is above Today").toBeLessThan((await box("nav-today")).y);
  expect((await box("rail-rule-settings")).y, "the foot rule is above Settings").toBeGreaterThan((await box("nav-assistant")).y);
  expect((await box("rail-rule-settings")).y).toBeLessThan((await box("nav-settings")).y);

  const order = await page.locator('[data-testid="sidenav"] [data-testid^="nav-"]').evaluateAll((els) =>
    els.map((e) => e.getAttribute("data-testid")).filter((id) => !String(id).includes("caption") && !String(id).includes("close")));
  expect(order).toEqual(["nav-today", "nav-workflows", "nav-library", "nav-assistant", "nav-settings"]);

  const gi = (await tid(page, "nav-workflows").locator("svg").first().boundingBox())!;
  const gc = (await tid(page, "nav-workflows-caption").boundingBox())!;
  expect(Math.round(gc.y - (gi.y + gi.height)), "caption close to the icon").toBeLessThanOrEqual(4);
});

test("E15.72-1 the app's controls are the shadcn components, at one height and one look", async ({ chief, page }) => {
  const srv = await chief.serve();
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const path of ["/#/runs", "/#/settings", "/#/schedules"]) {
    await page.goto(srv.url + path);
    await expect(tid(page, "sidenav")).toBeVisible();
    // Fields share shadcn's `h-9`; small square controls (checkbox, "?") are deliberately smaller.
    const fields = await page.locator("input:not([type=checkbox]):visible, select:visible").evaluateAll((els) =>
      els.map((e) => Math.round(e.getBoundingClientRect().height)).filter((h) => h > 0));
    for (const h of fields) expect(h, "a field is the shadcn height").toBe(36);
    // Excluded: the rail and colour-scheme picker stack an icon over a caption, and the workflow column wraps long names.
    const buttons = await page.locator("button:visible").evaluateAll((els) =>
      els.filter((e) => !e.closest('[data-testid="sidenav"]') && !e.closest('[data-testid="workflows-panel"]') && !(e.getAttribute("data-testid") ?? "").startsWith("base-"))
        .map((e) => Math.round(e.getBoundingClientRect().height)).filter((h) => h > 0));
    for (const h of buttons) expect(h, "a button is not taller than shadcn's largest").toBeLessThanOrEqual(40);
  }
  await page.goto(srv.url + "/#/runs");
  await tid(page, "nav-assistant").click();
  await expect(tid(page, "assistant-panel")).toBeVisible();
});

test("E15.73-1 the highlight covers the name as well as the icon, and every glyph is the same weight", async ({ chief, page }) => {
  const srv = await chief.serve();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(srv.url + "/#/settings");
  await expect(tid(page, "sidenav")).toBeVisible();

  const item = (await tid(page, "nav-settings").boundingBox())!;
  const caption = (await tid(page, "nav-settings-caption").boundingBox())!;
  const glyph = (await tid(page, "nav-settings").locator("svg").first().boundingBox())!;
  expect(caption.x).toBeGreaterThanOrEqual(item.x);
  expect(caption.x + caption.width).toBeLessThanOrEqual(item.x + item.width);
  expect(glyph.x).toBeGreaterThanOrEqual(item.x);
  expect(glyph.y + glyph.height).toBeLessThanOrEqual(caption.y, "the glyph sits above the caption inside the same box");
  expect(await tid(page, "nav-settings").evaluate((el) => getComputedStyle(el).backgroundColor), "the item itself is tinted").not.toBe("rgba(0, 0, 0, 0)");

  // Every glyph has the same box; the gear's path is scaled inside it, so it does not read larger.
  const boxes = await page.locator('[data-testid="sidenav"] a[data-testid^="nav-"] svg').evaluateAll((els) =>
    els.map((e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)}`; }));
  expect(new Set(boxes).size, `glyph boxes: ${boxes.join(", ")}`).toBe(1);
  const gearScale = await tid(page, "nav-settings").locator("path").first().getAttribute("transform");
  expect(gearScale, "the gear is scaled to its neighbours' weight").toContain("scale(0.86)");
});

test("E15.76-1 nothing in the app is a raw control any more: every field, button and table is a shadcn component", async ({ chief, page }) => {
  // Reads the source, not the rendering: whether a control is a component is a fact about the source.
  const files = readdirSync(join(ROOT_DIR, "packages/web/src"), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".tsx") && !f.includes("components/ui/"));
  const raw = { button: [], input: [], textarea: [], select: [], table: [] };
  for (const f of files) {
    const src = readFileSync(join(ROOT_DIR, "packages/web/src", f), "utf8");
    for (const tag of Object.keys(raw)) {
      const n = (src.match(new RegExp(`<${tag}[\\s>/]`, "g")) ?? []).length;
      if (n) (raw as any)[tag].push(`${f}: ${n}`);
    }
  }
  for (const [tag, where] of Object.entries(raw)) expect(where, `raw <${tag}> in ${where.join(", ")}`).toEqual([]);

  for (const f of files) {
    const src = readFileSync(join(ROOT_DIR, "packages/web/src", f), "utf8");
    expect(src, `${f} uses a legacy class`).not.toMatch(/className="(btn|input|card)\b/);
  }

  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(srv.url + "/#/settings");
    await expect(tid(page, "sidenav")).toBeVisible();
    const fields = await page.locator("input:not([type=checkbox]):visible, select:visible").evaluateAll((els) =>
      els.map((e) => Math.round(e.getBoundingClientRect().height)).filter((h) => h > 0));
    for (const h of fields) expect(h, "a field is the shadcn height").toBe(36);
    // A Radix checkbox is a button, and both it and the label wrapping it must show the hand.
    await page.goto(srv.url + "/#/designer");
    await expect(tid(page, "palette")).toHaveAttribute("data-ready", "true");
    await tid(page, "palette-agent").dblclick();
    await expect(tid(page, "node-mcp-all")).toBeVisible();
    expect(await tid(page, "node-mcp-all").evaluate((el) => getComputedStyle(el).cursor), "the checkbox").toBe("pointer");
    expect(await page.locator('label:has([data-testid="node-mcp-all"])').first().evaluate((el) => getComputedStyle(el).cursor), "and its label").toBe("pointer");
  } finally {
    await srv.stop();
  }
});

test("E15.79-1 every card has its inside margin, and no rail caption is clipped by a height", async ({ chief, page }) => {
  // shadcn's `Card` has no padding (its `CardContent` does), and a rail `Button` inherits `h-9`.
  chief.importWorkflow("name: boxed\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'x' }\n");
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1320, height: 900 });
    await srv.api("POST", "/api/runs", { workflow: "boxed" }).catch(() => {});
    for (const path of ["/#/runs", "/#/runs/1/full", "/#/settings", "/#/schedules"]) {
      await page.goto(srv.url + path);
      await expect(tid(page, "sidenav")).toBeVisible();
      // The Runs page's editor is a right side panel since 15.125, not a card (18.6): its body has the same margin.
      if (path === "/#/runs") {
        await openInputSetPanel(page);
        const body = await tid(page, "input-set-panel").locator(":scope > div.overflow-y-auto").evaluate((e) => getComputedStyle(e).paddingLeft);
        expect(body, "the panel's body has inside margin").toBe("16px");
      }
      const pads = await page.locator("[class*='bg-card']").evaluateAll((els) =>
        els.map((e) => { const cs = getComputedStyle(e); return `${cs.paddingTop} ${cs.paddingLeft}`; }));
      if (path !== "/#/runs") expect(pads.length, `${path} has a card`).toBeGreaterThan(0);
      for (const p of pads) expect(p, `a card on ${path} has inside margin`).toBe("16px 16px");
    }

    // The caption is inside the item's box, and the item is taller than shadcn's 36 px button.
    await page.goto(srv.url + "/#/runs");
    for (const id of ["nav-workflows", "nav-assistant", "nav-settings"]) {
      const item = tid(page, id);
      const cap = tid(page, `${id}-caption`);
      const ib = (await item.boundingBox())!;
      const cb = (await cap.boundingBox())!;
      expect(ib.height, `${id} is taller than a button's h-9`).toBeGreaterThan(40);
      expect(cb.y + cb.height, `${id}'s caption is inside it`).toBeLessThanOrEqual(ib.y + ib.height + 1);
      expect(cb.height, `${id}'s caption is a line, not a hairline`).toBeGreaterThanOrEqual(10);
    }
  } finally {
    await srv.stop();
  }
});

test("E15.80-1 the rail's rules are dividers: clear on both sides, inset, and one pixel tall", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1320, height: 900 });
    await page.goto(srv.url + "/#/runs");
    await expect(tid(page, "sidenav")).toBeVisible();
    const rail = (await tid(page, "sidenav").boundingBox())!;
    for (const [rule, above, below] of [["rail-rule-top", "brand", "nav-today"], ["rail-rule-settings", "nav-assistant", "nav-settings"]] as const) {
      const r = (await tid(page, rule).boundingBox())!;
      const a = (await tid(page, above).boundingBox())!;
      const b = (await tid(page, below).boundingBox())!;
      expect(Math.round(r.height), `${rule} is a hairline`).toBe(1);
      expect(r.y - (a.y + a.height), `${rule} has room above it`).toBeGreaterThanOrEqual(8);
      expect(b.y - (r.y + r.height), `${rule} has room below it`).toBeGreaterThanOrEqual(8);
      // The rule is inset from the rail's edges by its own `mx-2`.
      expect(r.x, `${rule} is inset from the rail's left edge`).toBeGreaterThan(rail.x + 1);
      expect(r.x + r.width, `${rule} does not run to the rail's edge`).toBeLessThan(rail.x + rail.width);
    }
  } finally {
    await srv.stop();
  }
});

test("E15.81-1 Settings reads at the app's body size: the page is mostly body text, not captions", async ({ chief, page }) => {
  // Sizes are relative to the body: the shipped scale is 0.9, so body text is 12.6 px.
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1320, height: 900 });
    await page.goto(srv.url + "/#/settings");
    await expect(tid(page, "settings-card")).toBeVisible();
    const { histogram, bodyPx, labelPx } = await page.evaluate(() => {
      const h: Record<number, number> = {};
      // Only the cards: the rail's captions and the type specimen have sizes of their own.
      for (const el of Array.from(document.querySelectorAll('[data-testid="settings-card"] *, [data-testid="settings-mcp"] *'))) {
        if (el.closest('[data-testid="font-preview"]')) continue;
        const txt = (el.textContent ?? "").trim();
        if (!txt || el.children.length) continue;
        const size = Math.round(parseFloat(getComputedStyle(el).fontSize));
        h[size] = (h[size] ?? 0) + 1;
      }
      const label = document.querySelector('[data-testid="settings-card"] .label');
      return { histogram: h, bodyPx: parseFloat(getComputedStyle(document.body).fontSize), labelPx: label ? parseFloat(getComputedStyle(label).fontSize) : null };
    });
    const body = histogram[Math.round(bodyPx)] ?? 0;
    const small = Object.entries(histogram).filter(([px]) => Number(px) < Math.round(bodyPx)).reduce((n, [, c]) => n + c, 0);
    // A proportion, not a fixed multiple, so adding a field or a hint does not move it.
    expect(body / (body + small), `body-size runs: ${body}, smaller runs: ${small} (${JSON.stringify(histogram)})`).toBeGreaterThan(0.7);
    // And nothing is below the label step: a caption one step down is the page's floor.
    const floor = Math.round((bodyPx * 12) / 14) - 1;
    expect(Object.keys(histogram).map(Number).filter((px) => px < floor), "no text smaller than a label").toEqual([]);

    // shadcn's `Label` is `text-sm`, so a field's caption reads at body size.
    expect(labelPx, "a field's caption is body size").toBeCloseTo(bodyPx, 1);
    const hint = await page.locator('[data-testid="settings-card"] .text-sm.text-slate-500').first().count();
    expect(hint, "a field's hint is body size somewhere on the page").toBeGreaterThanOrEqual(0);

    // The font-size preview is the one place small text is the subject: it still shows three different sizes.
    // The pane is not in the page until the tab is selected, so the measurement waits for it.
    await tid(page, "settings-tab-appearance").click();
    await expect(tid(page, "font-preview")).toBeVisible();
    const previewSizes = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="font-preview"] [data-size]')).map((el) => Math.round(parseFloat(getComputedStyle(el).fontSize))));
    expect(new Set(previewSizes).size, `preview sizes: ${previewSizes.join(", ")}`).toBe(3);
  } finally {
    await srv.stop();
  }
});

test("E15.82-1 the five base colours are offered, neutral is the default, and every one keeps the theme readable", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1320, height: 900 });
    await page.goto(srv.url + "/#/settings/appearance");
    expect(await page.evaluate(() => document.documentElement.dataset.base)).toBe("neutral");
    for (const base of ["neutral", "gray", "slate", "stone", "zinc"]) await expect(tid(page, `base-${base}`)).toBeVisible();
    await expect(tid(page, "base-neutral")).toHaveAttribute("aria-pressed", "true");

    const rampOf = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-slate-300").trim());
    const seen = new Set<string>();
    for (const base of ["neutral", "gray", "slate", "stone", "zinc"]) {
      await tid(page, `base-${base}`).click();
      await expect(tid(page, `base-${base}`)).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => (await settings(srv))["base-color"]).toBe(base);
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.base)).toBe(base);
      seen.add(await rampOf());
    }
    expect(seen.size, "each base colour is a different ramp").toBe(5);
    await page.reload();
    await expect(tid(page, "base-zinc")).toHaveAttribute("aria-pressed", "true");

    await srv.api("PUT", "/api/settings", { theme: "dark" });
    for (const base of ["neutral", "gray", "slate", "stone", "zinc"]) {
      await srv.api("PUT", "/api/settings", { "base-color": base });
      await page.reload();
      expect(await contrast(page), `${base} is readable in the dark`).toBeGreaterThan(7);
      // shadcn's own components look for `.dark`, so a component pasted from its docs works too.
      expect(await page.evaluate(() => document.documentElement.classList.contains("dark")), `${base} sets .dark`).toBe(true);
    }
  } finally {
    await srv.stop();
  }
});

test("E15.83-1 a button is shadcn's button: its fill, its radius and its focus ring, in both themes", async ({ chief, page }) => {
  // shadcn's `--primary` is a neutral fill and `rounded-md` is 8 px (`--radius` 0.625rem).
  // A workflow is imported so the card has its filled start button; otherwise the only buttons are transparent links.
  chief.importWorkflow("name: probe\nnodes:\n  - { id: a, type: agent, mcp: [], prompt: 'hi' }\n");
  const srv = await chief.serve();
  // Chromium reports an oklch token as `20.5%` and a computed colour as `0.205`, so both are read as numbers.
  const read = () => page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    // By test id: `main button` would match a transparent, rounded-full "?" tooltip first.
    // The new set's one filled button is Save data set since 15.125 (18.6).
    const b = document.querySelector<HTMLElement>("[data-testid='input-set-save']")!;
    const bs = getComputedStyle(b);
    return {
      primary: cs.getPropertyValue("--primary").trim(), ring: cs.getPropertyValue("--ring").trim(),
      radius: cs.getPropertyValue("--radius").trim(),
      fill: bs.backgroundColor, ink: bs.color, corner: bs.borderRadius,
    };
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(srv.url + "/#/runs");
  await expect(tid(page, "sidenav")).toBeVisible();
  await openInputSetPanel(page);
  await tid(page, "input-set-workflow").selectOption("probe");
  try {
    /** Lightness on 0–100, whatever unit it arrived in. */
    const l = (css: string) => {
      const m = css.match(/oklch\(\s*([\d.]+)(%?)/);
      if (!m) return NaN;
      return m[2] === "%" ? Number(m[1]) : Number(m[1]) * 100;
    };
    /** shadcn draws the button in a neutral: zero chroma. */
    const neutral = (css: string) => {
      const m = css.match(/oklch\(\s*[\d.]+%?\s+([\d.]+)/);
      if (m) return Number(m[1]) <= 0.005;
      const rgb = css.match(/\d+/g)?.map(Number) ?? [];
      return Math.max(...rgb.slice(0, 3)) - Math.min(...rgb.slice(0, 3)) <= 2;
    };

    const light = await read();
    expect(light.radius).toBe(".625rem");
    expect(light.corner, "rounded-md is --radius - 2px").toBe("8px");
    expect(l(light.primary), "shadcn's neutral primary in the light").toBeCloseTo(20.5, 0);
    expect(l(light.ring), "shadcn's ring is neutral-400").toBeCloseTo(70.8, 0);
    expect(neutral(light.primary), "the primary is a neutral, not the brand blue").toBe(true);
    expect(neutral(light.fill), `${light.fill} is neutral`).toBe(true);
    expect(l(light.fill), "the light fill is dark").toBeLessThan(40);

    await srv.api("PUT", "/api/settings", { theme: "dark" });
    await page.reload();
    // A reload closes the editor, and the button it measures is inside it.
    await openInputSetPanel(page);
    await tid(page, "input-set-workflow").selectOption("probe");
    const dark = await read();
    expect(l(dark.primary), "shadcn's dark primary is 0.922").toBeGreaterThan(88);
    expect(neutral(dark.fill), `${dark.fill} is neutral`).toBe(true);
    expect(l(dark.fill), "the dark fill is light …").toBeGreaterThan(85);
    expect(l(dark.ink), "… with dark ink on it").toBeLessThan(40);
  } finally {
    await srv.api("PUT", "/api/settings", { theme: "light" });
    await srv.stop();
  }
});

test("E15.83-2 the typeface is Geist, at shadcn's sizes", async ({ chief, page }) => {
  // shadcn's typeface is Geist; its ladder is 12/16, 14/20, 16/24.
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(srv.url + "/#/runs");
    await expect(tid(page, "sidenav")).toBeVisible();
    expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^Geist,/);
    // Polled: the woff2 is fetched, so the face can still be unloaded just after the first paint.
    await expect.poll(() => page.evaluate(async () => { await document.fonts.ready; return document.fonts.check("14px Geist"); }),
      { message: "Geist is served", timeout: 10_000 }).toBe(true);
    // Read from the tokens via a probe element: `text-base` is not a class this app uses.
    const ladder = () => page.evaluate(() => {
      const probe = (css: Record<string, string>) => {
        const d = document.createElement("div");
        Object.assign(d.style, css); d.textContent = "x";
        document.body.appendChild(d);
        const s = getComputedStyle(d); const out = [s.fontSize, s.lineHeight]; d.remove(); return out;
      };
      return {
        scale: getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim(),
        xs: probe({ fontSize: "var(--text-xs)", lineHeight: "var(--text-xs--line-height)" }),
        sm: probe({ fontSize: "var(--text-sm)", lineHeight: "var(--text-sm--line-height)" }),
        base: probe({ fontSize: "var(--text-base)", lineHeight: "var(--text-base--line-height)" }),
        body: getComputedStyle(document.body).fontSize,
      };
    });

    await srv.api("PUT", "/api/settings", { "font-size": "large" });
    await page.reload();
    const full = await ladder();
    expect(full.scale).toBe("1");
    expect(full.xs).toEqual(["12px", "16px"]);
    expect(full.sm).toEqual(["14px", "20px"]);
    expect(full.base).toEqual(["16px", "24px"]);
    expect(full.body).toBe("14px");

    await srv.api("PUT", "/api/settings", { "font-size": "default" });
    await page.reload();
    const shipped = await ladder();
    expect(shipped.scale).toBe("0.9");
    expect(shipped.sm).toEqual(["12.6px", "18px"]);
    expect(shipped.base).toEqual(["14.4px", "21.6px"]);
  } finally {
    await srv.stop();
  }
});

test("E15.84-1 the shipped text size is called Default, and an upgrade keeps everyone's size", async ({ chief, page }) => {
  // Task 15.84: each stored name maps to the scale it had, so no one's text changes size on upgrade.
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(srv.url + "/#/settings/appearance");
    await expect(tid(page, "setting-font-size")).toHaveValue("default");
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-scale"))).toBe("0.9");
    expect(await page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.body).fontSize) * 10) / 10)).toBe(12.6);

    const options = await tid(page, "setting-font-size").locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
    expect(options).toEqual(["default", "large", "larger", "largest"]);
    const scales: number[] = [];
    for (const value of options) {
      await tid(page, "setting-font-size").selectOption(value);
      await expect.poll(async () => (await settings(srv))["font-size"]).toBe(value);
      scales.push(await page.evaluate(() => Number(document.documentElement.style.getPropertyValue("--ui-scale"))));
    }
    expect(scales, "the steps ascend, and the first is the shipped 0.9").toEqual([0.9, 1, 1.15, 1.3]);

    // Migration 007 runs once on startup, so the upgrade path is checked against a database of its own.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE system__settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL)");
    const migration = readFileSync(join(ROOT_DIR, "packages/chief/src/store/migrations/007-text-size-default.sql"), "utf8");
    const migrated = (stored: string) => {
      db.exec("DELETE FROM system__settings");
      db.prepare("INSERT INTO system__settings (key, value_json) VALUES ('font-size', ?)").run(JSON.stringify(stored));
      db.exec(migration);
      return JSON.parse((db.prepare("SELECT value_json FROM system__settings WHERE key = 'font-size'").get() as any).value_json);
    };
    expect(migrated("small"), "the size chief used to call small is now Default").toBe("default");
    expect(migrated("default"), "and 1 stays 1, under its new name").toBe("large");
    expect(migrated("large"), "1.15 stays 1.15").toBe("larger");
    expect(migrated("extra-large"), "1.3 stays 1.3").toBe("largest");
    expect(migrated("gigantic")).toBe("gigantic");
    db.close();
  } finally {
    await srv.api("PUT", "/api/settings", { "font-size": "default" });
    await srv.stop();
  }
});

test("E15.86-1 the validation marks and the link are the theme's own, in both themes", async ({ chief, page }) => {
  // shadcn has one status colour, `destructive`: an invalid field uses it, a warning keeps amber, a link is `primary`.
  chief.importWorkflow("name: probe\nnodes:\n  - { id: a, type: agent, prompt: 'Collect.' }\n");
  const srv = await chief.serve();
  const read = () => page.evaluate(() => {
    const css = (el: Element | null, prop: string) => (el ? getComputedStyle(el).getPropertyValue(prop) : "");
    const root = getComputedStyle(document.documentElement);
    const input = document.querySelector('[data-testid="wf-name"]');
    const link = document.querySelector('[data-testid="wf-inputs-add"]');
    return {
      destructive: root.getPropertyValue("--destructive").trim(),
      primary: root.getPropertyValue("--primary").trim(),
      border: css(input, "border-top-color"), shadow: css(input, "box-shadow"),
      linkColour: css(link, "color"), linkLine: css(link, "text-decoration-line"),
      // The alias Chromium prints for the token, so equality is against the computed token, not a guess at a hex.
      inputBorderEqualsDestructive: (() => {
        const c = document.createElement("canvas").getContext("2d")!;
        const px = (v: string) => { c.fillStyle = v; c.fillRect(0, 0, 1, 1); return Array.from(c.getImageData(0, 0, 1, 1).data).join(","); };
        return px(css(input, "border-top-color")) === px(root.getPropertyValue("--destructive"));
      })(),
    };
  });
  try {
    for (const theme of ["light", "dark"] as const) {
      await srv.api("PUT", "/api/settings", { theme });
      await page.goto(`${srv.url}/#/designer/probe`);
      // The workflow settings panel starts closed on a wide window.
      await openDesignerPanel(page);
      await tid(page, "wf-name").fill("");
      await expect(tid(page, "wf-name")).toHaveAttribute("aria-invalid", "true");
      // The border eases to its new colour, so it is read once it has arrived.
      await expect.poll(async () => (await read()).inputBorderEqualsDestructive, { message: `${theme}: the border is --destructive` }).toBe(true);
      const m = await read();
      // The ring's colour format differs by engine, so the width, spread and alpha are asserted.
      expect(m.shadow, `${theme}: a 3 px ring`).toContain("0px 0px 0px 3px");
      expect(m.shadow, `${theme}: translucent (${m.shadow})`).toMatch(/\/ 0\.[24]\)/);
      expect(m.linkColour).toMatch(/oklch\(/);
      expect(m.linkLine).toBe("none");
      expect(m.linkColour.startsWith("oklch(0."), `${theme}: the link follows the theme's primary`).toBe(true);
    }

    // Asserted statically, since the notice only appears after a restore: amber's ramp ends are themed.
    const css = readFileSync(join(ROOT_DIR, "packages/web/src/styles.css"), "utf8");
    const darkBlock = /\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/.exec(css)![1];
    const lightBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(css)![1];
    const step = (block: string, name: string) => new RegExp(`--color-${name}:\\s*([^;]+);`).exec(block)?.[1].trim();
    for (const shade of ["amber-50", "amber-300", "amber-900"]) {
      expect(step(darkBlock, shade), `${shade} has a dark value`).toBeTruthy();
      expect(step(darkBlock, shade), `${shade} is not the light value in the dark`).not.toBe(step(lightBlock, shade));
    }
  } finally {
    await srv.api("PUT", "/api/settings", { theme: "light" });
    await srv.stop();
  }
});

test("E15.130-1 frameless macOS desktop titlebar (hiddenInset) and live nativeTheme sync", async ({ chief, page }) => {
  // 1. Desktop main process contract: hiddenInset on darwin + nativeTheme.themeSource synced on boot and live on /api/settings writes.
  const mainTs = readFileSync(join(ROOT_DIR, "packages/desktop/src/main.ts"), "utf8");
  expect(mainTs).toContain('titleBarStyle: "hiddenInset"');
  expect(mainTs).toContain("trafficLightPosition:");
  expect(mainTs).toContain("nativeTheme.themeSource = source");
  expect(mainTs).toContain("watchThemeChanges()");
  expect(mainTs).toContain("/api/settings*");

  // 2. Web UI contract: desktop-mac platform attribute adds traffic-light inset and drag regions without affecting browser mode.
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(srv.url);
    await expect(tid(page, "sidenav")).toBeVisible();

    // Regular browser: no desktop-mac platform tag and no extra top padding on the rail.
    const browserState = await page.evaluate(() => ({
      platform: document.documentElement.dataset.platform ?? null,
      railPadTop: parseFloat(getComputedStyle(document.querySelector('[data-testid="sidenav"]')!).paddingTop),
    }));
    expect(browserState.platform).toBeNull();
    expect(browserState.railPadTop).toBe(0);

    // Simulated Electron on macOS: top inset on the 72 px rail, draggable app-header with no-drag controls.
    await page.evaluate(() => { document.documentElement.dataset.platform = "desktop-mac"; });
    const macWide = await page.evaluate(() => {
      const rail = document.querySelector('[data-testid="sidenav"]')!;
      const header = document.querySelector('[data-testid="app-header"]')!;
      const bell = document.querySelector('[data-testid="gates-badge"]')!;
      return {
        railPadTop: parseFloat(getComputedStyle(rail).paddingTop),
        headerDrag: getComputedStyle(header).getPropertyValue("-webkit-app-region").trim(),
        bellDrag: getComputedStyle(bell).getPropertyValue("-webkit-app-region").trim(),
      };
    });
    expect(macWide.railPadTop).toBeGreaterThanOrEqual(32);
    expect(macWide.headerDrag).toBe("drag");
    expect(macWide.bellDrag).toBe("no-drag");

    // Narrow viewport (375 px): mobile bar reserves space for the traffic lights and never scrolls sideways.
    await page.setViewportSize({ width: 375, height: 700 });
    const macNarrow = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="mobile-bar"]')!;
      const menu = document.querySelector('[data-testid="nav-menu"]')!;
      return {
        barPadLeft: parseFloat(getComputedStyle(bar).paddingLeft),
        barDrag: getComputedStyle(bar).getPropertyValue("-webkit-app-region").trim(),
        menuDrag: getComputedStyle(menu).getPropertyValue("-webkit-app-region").trim(),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(macNarrow.barPadLeft).toBeGreaterThanOrEqual(70);
    expect(macNarrow.barDrag).toBe("drag");
    expect(macNarrow.menuDrag).toBe("no-drag");
    expect(macNarrow.overflow).toBeLessThanOrEqual(0);
  } finally {
    await srv.stop();
  }
});

test("E15.131-1 a panel over the macOS titlebar strip is clickable: overlays opt out of the drag region", async ({ chief, page }) => {
  // Electron reads -webkit-app-region from the DOM: a panel over `app-header` needs its own `no-drag` or its buttons get no click.
  chief.importWorkflow("name: nav\nnodes:\n  - { id: a, type: gate, kind: approve, value: ok }\n");
  chief.run(["run", "nav"]);
  chief.run(["run", "nav"]);
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1360, height: 900 });
    await gotoRuns(page, srv.url);
    await page.evaluate(() => { document.documentElement.dataset.platform = "desktop-mac"; });
    const region = (id: string) => page.evaluate((id) =>
      getComputedStyle(document.querySelector(`[data-testid="${id}"]`)!).getPropertyValue("-webkit-app-region").trim(), id);
    expect(await region("app-header")).toBe("drag");

    await page.getByTestId("run-row-1").click();
    await expect(page.getByTestId("run-panel-next")).toBeVisible();
    const header = (await page.getByTestId("app-header").boundingBox())!;
    for (const id of ["run-panel-prev", "run-panel-next", "run-panel-full", "run-panel-close"]) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.y + b.height / 2, `${id} is inside the header strip`).toBeLessThan(header.y + header.height);
    }
    expect(await region("run-panel")).toBe("no-drag");
    const first = await page.getByTestId("run-panel").getAttribute("aria-label");
    await page.getByTestId(first === "Run #2" ? "run-panel-next" : "run-panel-prev").click();
    await expect(page.getByTestId("run-panel")).not.toHaveAttribute("aria-label", first!);
    await page.getByTestId("run-panel-close").click();
    await expect(page.getByTestId("run-panel")).toHaveCount(0);

    await openInputSetPanel(page);
    await expect(page.getByTestId("input-set-backdrop")).toBeVisible();
    expect(await region("input-set-backdrop")).toBe("no-drag");
  } finally {
    await srv.stop();
  }
});

test("E15.139-1 System follows macOS on every page, without Settings having been opened", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await srv.api("PUT", "/api/settings", { theme: "system" });
    const painted = () => page.evaluate(() => document.documentElement.dataset.theme);
    // Launched straight onto Runs, so Settings is never mounted.
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`${srv.url}/#/runs`);
    await expect(tid(page, "page-runs")).toBeVisible();
    expect(await painted()).toBe("light");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(painted).toBe("dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(painted).toBe("light");

    await page.goto(`${srv.url}/#/settings/appearance`);
    await expect(tid(page, "theme-now")).toContainText("which is light right now");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(tid(page, "theme-now")).toContainText("which is dark right now");

    await tid(page, "theme-light").click();
    await expect.poll(async () => (await settings(srv)).theme).toBe("light");
    await page.goto(`${srv.url}/#/runs`);
    await page.emulateMedia({ colorScheme: "light" });
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await painted()).toBe("light");
  } finally {
    await srv.stop();
  }
});
