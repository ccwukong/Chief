import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Dev API server; `CHIEF_DEV_API` overrides it (used by the e2e proxy case). */
const api = process.env.CHIEF_DEV_API ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // The server accepts only its own Host and Origin, so the proxy rewrites both (dev only).
    proxy: {
      "/api": {
        target: api,
        changeOrigin: true,
        configure(proxy) { proxy.on("proxyReq", (req: { setHeader(name: string, value: string): void }) => req.setHeader("origin", api)); },
      },
    },
  },
});
