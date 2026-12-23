import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { atriumSettings } from "@atrium/sdk";
import { startHello } from "@atrium/example-hello-system";

const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url));

function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", bin, ...args],
      { env: { ...process.env, NO_COLOR: "1" } },
      (err, stdout, stderr) =>
        resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
    );
  });
}

describe("atrium command", () => {
  let hello: Awaited<ReturnType<typeof startHello>>;
  beforeAll(async () => {
    hello = await startHello({
      token: "secret",
      atrium: atriumSettings({ ATRIUM_URL: "https://atrium.example.com" }),
    });
  });
  afterAll(() => hello.close());

  it("exits 0 when the system passes, 1 when it fails", async () => {
    const ok = await run([
      "check",
      hello.url,
      "--atrium-origin",
      "https://atrium.example.com",
      "--token",
      "secret",
    ]);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain("OK: 8 passed");
    const failed = await run(["check", hello.url, "--atrium-origin", "https://other.example.com"]);
    expect(failed.code).toBe(1);
    expect(failed.stdout).toContain("✗ Pages can be shown in Atrium");
  });

  it("prints JSON", async () => {
    const { stdout } = await run(["check", hello.url, "--json"]);
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, system: { id: "hello" } });
  });

  it("exits 2 on a usage error", async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(["check"])).code).toBe(2);
    expect((await run(["check", "not a url"])).code).toBe(2);
    expect((await run(["--version"])).stdout.trim()).toBe("0.1.0");
  });
});
