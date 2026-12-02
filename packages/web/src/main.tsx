import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import "./styles.css";
import { loadDrafts } from "./ui";
import { applyAppearance, followSystem, isBaseColor, isTextScale, isTheme } from "./theme";

// styles.css reserves room for the traffic lights and enables window dragging under this flag (15.130).
if (/\bElectron\//.test(navigator.userAgent) && /Mac/i.test(navigator.userAgent)) {
  document.documentElement.dataset.platform = "desktop-mac";
}

// Read before the first render so fields start with their drafts and there is no white flash in dark mode.
Promise.all([
  loadDrafts(),
  fetch("/api/settings").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
]).then(([, settings]) => {
  const s = settings as Record<string, unknown>;
  applyAppearance(isTheme(s.theme) ? s.theme : "system", isTextScale(s["font-size"]) ? s["font-size"] : "default", isBaseColor(s["base-color"]) ? s["base-color"] : "neutral");
  // Installed here, not in Settings, so every page follows the system theme (15.139).
  followSystem();
  createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
});
