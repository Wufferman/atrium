import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `--mode demo` builds a static demo (GitHub Pages) that runs against an in-browser backend.
export default defineConfig(({ mode }) => ({
  base: mode === "demo" ? (process.env.DEMO_BASE ?? "/atrium/") : "/",
  plugins: [react()],
  // The demo also serves stand-in pages for its sample systems.
  publicDir: mode === "demo" ? "public-demo" : "public",
  define: { "import.meta.env.VITE_DEMO": JSON.stringify(mode === "demo") },
  build: { outDir: mode === "demo" ? "dist-demo" : "dist" },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4000" } },
}));
