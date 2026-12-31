import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/password.js";

describe("passwords", () => {
  it("hashes with a new salt each time and recognises the password", async () => {
    const [a, b] = await Promise.all([hashPassword("correct horse"), hashPassword("correct horse")]);
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[\w+/]{22}\$[\w+/]{43}$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword(a, "correct horse")).toBe(true);
    expect(await verifyPassword(a, "wrong horse")).toBe(false);
  });

  it("recognises passwords hashed with the library used before, and by other settings", async () => {
    // Made by @node-rs/argon2 for "hunter2 æøå".
    const old =
      "$argon2id$v=19$m=19456,t=2,p=1$h/nppNygsSsbFLI06Gqzdg$Xu73GvnYcHCUSZS+4D/t8aVFO6gMQgX5BG5U1ovEuNQ";
    expect(await verifyPassword(old, "hunter2 æøå")).toBe(true);
    expect(await verifyPassword(old, "hunter2")).toBe(false);
    expect(
      await verifyPassword(
        "$argon2id$v=19$m=8192,t=3,p=4$kD57Vp7jE2jLOm6g8SC+XA$lji7ZCqXu+Njscf4BFQkH/WUnDlKxAS6JPVtislKOUw",
        "hunter2 æøå",
      ),
    ).toBe(true);
  });

  it("takes no password for something that is not a hash", async () => {
    for (const h of [
      "",
      "plain",
      "$argon2i$v=19$m=8,t=1,p=1$AAAAAAAAAAA$AAAA",
      "$argon2id$v=19$m=1,t=0,p=0$AA$AA",
    ])
      expect(await verifyPassword(h, "")).toBe(false);
  });
});
