/**
 * An ASP.NET Core system (examples/hello-aspnet, on sdks/dotnet) joins a real Atrium next to the Node example, and the
 * two call each other through it: Atrium's search calls the .NET system with a token it signs, the .NET system calls
 * hello's capability with the secret that follows from its connect token, and hello's event reaches it signed.
 * Skipped where the .NET SDK is not installed. HELLO_ASPNET_RID=linux-x64 builds it self-contained on Microsoft's runtime;
 * with ATRIUM_EXPECT_MLDSA=1 the test then requires quantum-safe (ML-DSA-65) tokens, which also needs OpenSSL 3.5.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { atriumSettings } from "@atrium/sdk";
import { startHello } from "@atrium/example-hello-system";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { Browser, freePort } from "./helpers.js";

const dotnet = (() => {
  try {
    execFileSync("dotnet", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const project = resolve(import.meta.dirname, "../../../examples/hello-aspnet/HelloAspNet.csproj");

describe.skipIf(!dotnet)("an ASP.NET Core system", () => {
  let atrium: Atrium;
  let base: string;
  let admin: Browser;
  let csrf: string;
  let hello: Awaited<ReturnType<typeof startHello>>;
  let net: ChildProcess;
  let netUrl: string;
  let out: string;
  let log = "";

  const until = async <T>(what: string, check: () => Promise<T | undefined>, ms = 30_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await check().catch(() => undefined);
      if (v !== undefined) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}\n${log}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "hello-aspnet-"));
    const rid = process.env.HELLO_ASPNET_RID;
    execFileSync(
      "dotnet",
      [
        "build",
        project,
        "-c",
        "Release",
        "-o",
        out,
        "--nologo",
        "-v",
        "q",
        ...(rid ? ["-r", rid, "-p:SelfContained=true"] : []),
      ],
      { stdio: "pipe" },
    );

    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    atrium = await buildApp({
      config: loadConfig({ ATRIUM_PUBLIC_URL: base, ATRIUM_REFRESH_MINUTES: "0", ATRIUM_ALLOW_HTTP: "1" }),
      db: await openDatabase(":memory:"),
    });
    await atrium.app.listen({ port, host: "127.0.0.1" });
    admin = new Browser(base);
    await admin.json("/api/setup", {
      email: "admin@example.com",
      name: "Admin",
      password: "correct horse battery",
    });
    csrf = (await admin.json("/api/session")).body.csrf;
    const token = async (systemId: string) =>
      (await admin.json("/api/admin/registration-tokens", { systemId }, csrf)).body.token as string;
    const approve = async (id: string, hash: string) => {
      const r = await admin.json(`/api/admin/systems/${id}/approve`, { hash }, csrf);
      expect(r.status).toBe(200);
    };

    hello = await startHello({
      atrium: atriumSettings({ ATRIUM_URL: base, ATRIUM_CONNECT_TOKEN: await token("hello") }),
    });
    await approve(
      "hello",
      (await admin.json("/api/admin/systems", { url: hello.url }, csrf)).body.system.currentHash,
    );

    // The .NET system registers itself at start-up with nothing but its connect token.
    const netPort = await freePort();
    netUrl = `http://127.0.0.1:${netPort}`;
    net = spawn(rid ? join(out, "HelloAspNet") : "dotnet", rid ? [] : [join(out, "HelloAspNet.dll")], {
      env: {
        ...process.env,
        ASPNETCORE_URLS: netUrl,
        PUBLIC_URL: netUrl,
        ATRIUM_URL: base,
        ATRIUM_CONNECT_TOKEN: await token("hello-aspnet"),
        DOTNET_NOLOGO: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    net.stdout!.on("data", (d) => (log += d));
    net.stderr!.on("data", (d) => (log += d));
    const system = await until("the .NET system to register", async () => {
      const r = await admin.go("/api/admin/systems/hello-aspnet");
      return r.ok
        ? ((await r.json()) as { system: { currentHash: string; status: string } }).system
        : undefined;
    });
    await approve("hello-aspnet", system.currentHash);
  }, 240_000);

  afterAll(async () => {
    net?.kill();
    await hello?.close();
    await atrium?.app.close();
    if (out) rmSync(out, { recursive: true, force: true });
  });

  it("passes Atrium's check", async () => {
    const r = await admin.json("/api/admin/systems/hello-aspnet/check", {}, csrf);
    const failed = r.body.results.filter((x: { status: string }) => x.status === "fail");
    expect(failed).toEqual([]);
    // Quantum safe where the .NET runtime has ML-DSA (.NET 10 from Microsoft with OpenSSL 3.5); RS256 elsewhere.
    const manifest = (await (await fetch(`${netUrl}/.well-known/atrium.json`)).json()) as {
      tokenSigning: string[];
    };
    if (process.env.ATRIUM_EXPECT_MLDSA === "1") expect(manifest.tokenSigning[0]).toBe("ML-DSA-65");
    const pq = r.body.results.find((x: { id: string }) => x.id === "atrium.quantum-safe");
    // It lists RS256 as well, so the check passes the signing but warns that RS256 is still accepted.
    expect(pq.title).toContain(
      manifest.tokenSigning[0] === "ML-DSA-65" ? "signed with ML-DSA-65" : "signed with RS256",
    );
  });

  it("answers Atrium's search with Atrium's token, and refuses anyone else", async () => {
    const r = await admin.json("/api/search?q=grace");
    const group = r.body.groups.find((g: { system: string }) => g.system === "hello-aspnet");
    expect(group.results.map((x: { title: string }) => x.title)).toEqual(["Grace, from ASP.NET"]);
    expect((await fetch(`${netUrl}/api/atrium/search?q=grace`)).status).toBe(401);
  });

  it("calls hello's capability through Atrium, and receives hello's signed event", async () => {
    const r = await fetch(`${netUrl}/api/greeting?name=Ada`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ greeting: "Hello, Ada!" });
    const event = await until("hello.greeted@1 to arrive", async () => {
      const e = await fetch(`${netUrl}/api/last-event`);
      return e.status === 200
        ? ((await e.json()) as { type: string; sender: string; data: unknown })
        : undefined;
    });
    expect(event).toEqual({ type: "hello.greeted@1", sender: "hello", data: { name: "Ada" } });
  });
});
