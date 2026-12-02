/**
 * Appearance (15.8): stored in chief's settings, not browser storage. Painted as
 * <html data-theme data-theme-choice data-base>; `styles.css` holds the palettes.
 */
import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark" | "system";
/** Tint of the greys only (not a theme); carried by `--color-slate-*` whichever family is chosen (styles.css). */
export const BASE_COLORS = { neutral: "Neutral", gray: "Gray", slate: "Slate", stone: "Stone", zinc: "Zinc" } as const;
export type BaseColor = keyof typeof BASE_COLORS;
/** `default` is deliberately 0.9 (formerly `small`); migration 007 renamed the stored values. */
export const TEXT_SCALES = { default: 0.9, large: 1, larger: 1.15, largest: 1.3 } as const;
export type TextScale = keyof typeof TEXT_SCALES;

export const isTheme = (v: unknown): v is Theme => v === "light" || v === "dark" || v === "system";
export const isBaseColor = (v: unknown): v is BaseColor => typeof v === "string" && v in BASE_COLORS;
export const isTextScale = (v: unknown): v is TextScale => typeof v === "string" && v in TEXT_SCALES;

const systemDark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;

export const resolvedTheme = (theme: Theme): "light" | "dark" => (theme === "system" ? (systemDark() ? "dark" : "light") : theme);

// Module state, not component state: the system listener outlives every component.
let current: { theme: Theme; scale: TextScale; base: BaseColor } = { theme: "system", scale: "default", base: "neutral" };

export const appearanceNow = () => ({ ...current });

const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };

export function applyAppearance(theme: Theme, scale: TextScale, base: BaseColor = "neutral"): void {
  current = { theme, scale, base };
  const html = document.documentElement;
  const dark = resolvedTheme(theme) === "dark";
  html.dataset.theme = dark ? "dark" : "light";
  html.dataset.themeChoice = theme;
  html.dataset.base = base;
  // `.dark` is only for pasted shadcn code using `dark:` variants; chief's CSS reads `[data-theme]`.
  html.classList.toggle("dark", dark);
  html.style.setProperty("--ui-scale", String(TEXT_SCALES[scale]));
  notify();
}

let following: MediaQueryList | null = null;
/** One listener for the app's lifetime; re-applies the current choice when the OS theme changes. */
export function followSystem(): void {
  if (following) return;
  following = window.matchMedia("(prefers-color-scheme: dark)");
  following.addEventListener("change", () => applyAppearance(current.theme, current.scale, current.base));
}

/** For components that draw their own colours (React Flow's canvas). */
export function useAppTheme(): "light" | "dark" {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    () => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"),
    () => "light",
  );
}
