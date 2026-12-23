import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db.js";

const config = loadConfig();
config.webDist ??= fileURLToPath(new URL("../../web/dist", import.meta.url));
const db = await openDatabase(config.database);
const atrium = await buildApp({ config, db, logger: true });
const stop = atrium.startBackground();
await atrium.app.listen({ port: config.port, host: config.host });
console.log(`Atrium on ${config.publicUrl.href}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    stop();
    await atrium.app.close();
    await db.destroy();
    process.exit(0);
  });
}
