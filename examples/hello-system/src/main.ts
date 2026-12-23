import { randomBytes } from "node:crypto";
import { atriumSettings } from "@atrium/sdk";
import { startHello } from "./app.js";

const token = process.env.HELLO_TOKEN || randomBytes(24).toString("base64url");
const hello = await startHello({
  token,
  atrium: atriumSettings(),
  port: Number(process.env.PORT ?? 4100),
  host: process.env.HOST ?? "127.0.0.1",
  baseUrl: process.env.PUBLIC_URL,
});

console.log(`hello-system on ${hello.url}`);
console.log(`  manifest: ${hello.url}/.well-known/atrium.json`);
if (!process.env.HELLO_TOKEN) console.log(`  capability token (set HELLO_TOKEN to choose one): ${token}`);
