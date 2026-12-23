import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Writes .br and .gz next to each script, style and SVG, so Atrium serves them compressed without doing it per request. */
function precompress(): Plugin {
  let outDir = "dist";
  return {
    name: "atrium-precompress",
    apply: "build",
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const walk = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
        );
      for (const file of walk(outDir).filter((f) => /\.(js|css|svg|html)$/.test(f))) {
        const body = readFileSync(file);
        if (body.length < 1024) continue;
        writeFileSync(`${file}.gz`, gzipSync(body, { level: 9 }));
        writeFileSync(
          `${file}.br`,
          brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
        );
      }
    },
  };
}

// `--mode demo` builds a static demo (GitHub Pages) that runs against an in-browser backend.
export default defineConfig(({ mode }) => ({
  base: mode === "demo" ? (process.env.DEMO_BASE ?? "/atrium/") : "/",
  plugins: mode === "demo" ? [react()] : [react(), precompress()],
  // The demo also serves stand-in pages for its sample systems.
  publicDir: mode === "demo" ? "public-demo" : "public",
  define: { "import.meta.env.VITE_DEMO": JSON.stringify(mode === "demo") },
  build: { outDir: mode === "demo" ? "dist-demo" : "dist" },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4000" } },
}));
