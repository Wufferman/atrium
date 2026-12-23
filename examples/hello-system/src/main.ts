import { randomBytes } from "node:crypto";
import { atriumSettings, registerWithAtrium } from "@atrium/sdk";
import { startHello } from "./app.js";

// Calls through Atrium carry tokens from Atrium's broker. HELLO_TOKEN is for calling hello directly.
const token = process.env.HELLO_TOKEN || randomBytes(24).toString("base64url");
const atrium = atriumSettings();
const hello = await startHello({
  token,
  atrium,
  port: Number(process.env.PORT ?? 4100),
  host: process.env.HOST ?? "127.0.0.1",
  baseUrl: process.env.PUBLIC_URL,
});

console.log(`hello-system on ${hello.url}`);
console.log(`  manifest: ${hello.url}/.well-known/atrium.json`);
if (!process.env.HELLO_TOKEN) console.log(`  capability token (set HELLO_TOKEN to choose one): ${token}`);

// Registers with Atrium when ATRIUM_URL and ATRIUM_REGISTRATION_TOKEN are set; does nothing otherwise.
await registerWithAtrium(atrium, hello.manifest);
