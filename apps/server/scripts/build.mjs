// Bundles the server into dist/main.js for production. npm packages stay external (installed with
// `pnpm deploy --prod`); the workspace's own packages (@atrium/*) are compiled in, since they ship as TypeScript.
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const external = Object.keys(pkg.dependencies).filter((d) => !d.startsWith("@atrium/"));

await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  external: external.flatMap((d) => [d, `${d}/*`]),
  // Bundled CommonJS code may call require(); give ESM output one.
  banner: {
    js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
  },
  logLevel: "info",
});
