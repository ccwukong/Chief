import tseslint from "typescript-eslint";
import { plugin as local } from "./eslint.local-rules.js";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "e2e/.tmp/**", "playwright-report/**", "test-results/**"] },
  ...tseslint.configs.recommended,
  {
    plugins: { local },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // Every TODO must name the task that owns it.
      "local/task-id-in-todos": "error",
    },
  },
  {
    // The page reaches the server over HTTP only: no engine, store, Node or Electron (dev plan §3).
    files: ["packages/web/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          { group: ["**/packages/chief/**", "**/chief/src/**", "@chief/*"], message: "The web UI talks to the engine over HTTP only. Importing engine or store code would pull Node and the database into the page (see dev plan §3, \"Desktop application\")." },
          { group: ["node:*", "fs", "path", "os", "child_process", "crypto", "http", "https", "url"], message: "No Node built-ins in the page: it runs in the browser and in the desktop window, which has no Node." },
          // `**/desktop/src/**` also catches relative imports that lack "packages/desktop".
          { group: ["electron", "electron/*", "**/packages/desktop/**", "**/desktop/src/**"], message: "The page is the same in a browser and in the desktop window: it never imports Electron. The wrapper reaches it over HTTP and through the window's own events." },
        ],
      }],
    },
  },
  {
    // Timers live in packages/web/src/polling.ts only.
    files: ["packages/web/src/**/*.{ts,tsx}"],
    ignores: ["packages/web/src/polling.ts"],
    rules: { "local/no-raw-timers": "error" },
  },
  {
    files: ["packages/chief/src/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          { group: ["**/packages/web/**", "**/web/src/**", "@web/*"], message: "The engine is headless: it never imports the web UI. The two talk over HTTP (packages/chief/src/server/app.ts)." },
          { group: ["electron", "electron/*", "**/packages/desktop/**"], message: "The engine runs as the CLI, as `chief serve` and inside the desktop app's child process: it never imports Electron. The app starts it as a program (packages/desktop/src/sidecar.ts)." },
        ],
      }],
    },
  },
  {
    files: ["packages/desktop/src/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          { group: ["**/packages/chief/**", "**/chief/src/**", "**/packages/web/**", "**/web/src/**", "@chief/*"], message: "The desktop app runs the bundled server as a child process and talks to it over HTTP; it does not import the engine or the page." },
          { group: ["node:sqlite", "bun:sqlite"], message: "Only the server opens the database. The app asks it over HTTP, so there is one owner of chief.db." },
        ],
      }],
    },
  },
);
