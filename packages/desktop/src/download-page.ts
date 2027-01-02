import type { DownloadState } from "./update.ts";

/** The small window an update's download is shown in (26.17). Filled by `downloadScript`; Cancel closes the window, which stops the download. */
export function downloadPage(): string {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Downloading Chief</title>
<style>
  :root{color-scheme:light dark;--bg:#f6f7f9;--text:#1c1f26;--muted:#5b6472;--track:#dfe3e9;--fill:#2563eb;--edge:#c9cfd8}
  @media (prefers-color-scheme:dark){:root{--bg:#080c12;--text:#e6e8ee;--muted:#9aa4b2;--track:#232a35;--fill:#60a5fa;--edge:#39424f}}
  body{font:13px -apple-system,BlinkMacSystemFont,sans-serif;margin:0;padding:20px 22px;background:var(--bg);color:var(--text);user-select:none}
  h1{font-size:14px;margin:0 0 12px}
  .track{height:8px;border-radius:4px;background:var(--track);overflow:hidden}
  .fill{height:100%;width:0;border-radius:4px;background:var(--fill)}
  .unknown .fill{width:30%;animation:slide 1.4s ease-in-out infinite alternate}
  @keyframes slide{from{margin-left:0}to{margin-left:70%}}
  @media (prefers-reduced-motion:reduce){.unknown .fill{animation:none}}
  .row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:12px}
  #detail{color:var(--muted);font-variant-numeric:tabular-nums}
  button{font:inherit;padding:3px 14px;border-radius:6px;border:1px solid var(--edge);background:transparent;color:inherit}
</style></head><body>
<h1 id="title" data-testid="download-title">Downloading Chief</h1>
<div id="bar" class="track unknown" data-testid="download-bar" role="progressbar" aria-labelledby="title" aria-valuemin="0" aria-valuemax="100"><div id="fill" class="fill"></div></div>
<div class="row"><span id="detail" data-testid="download-detail">Connecting to GitHub…</span><button id="cancel" data-testid="download-cancel" onclick="window.close()">Cancel</button></div>
</body></html>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

/** Run in that page for each step of the download. */
export function downloadScript(s: DownloadState): string {
  return `(() => {
    const s = ${JSON.stringify(s)}, by = (id) => document.getElementById(id), bar = by("bar");
    by("title").textContent = s.title;
    by("detail").textContent = s.detail;
    bar.classList.toggle("unknown", s.percent === null);
    by("fill").style.width = s.percent === null ? "" : s.percent + "%";
    if (s.percent === null) bar.removeAttribute("aria-valuenow"); else bar.setAttribute("aria-valuenow", String(s.percent));
  })()`;
}
