/** Passwords, hashed with Node's own Argon2id and kept in the usual form: $argon2id$v=19$m=…,t=…,p=…$salt$hash */
import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

// OWASP's recommendation: 19 MiB, two passes, one lane.
const NOW = { memory: 19_456, passes: 2, parallelism: 1 };

type Cost = typeof NOW;

const argon2id = (password: string, nonce: Buffer, cost: Cost, tagLength: number) =>
  new Promise<Buffer>((resolve, reject) =>
    argon2("argon2id", { message: password, nonce, tagLength, ...cost }, (err, hash) =>
      err ? reject(err) : resolve(hash),
    ),
  );

const text = (b: Buffer) => b.toString("base64").replace(/=+$/, "");

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await argon2id(password, salt, NOW, 32);
  return `$argon2id$v=19$m=${NOW.memory},t=${NOW.passes},p=${NOW.parallelism}$${text(salt)}$${text(hash)}`;
}

/** Whether the password belongs to the hash. A hash that cannot be read belongs to no password. */
export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([\w+/]+)\$([\w+/]+)$/.exec(stored);
  if (!m) return false;
  const wanted = Buffer.from(m[5]!, "base64");
  const cost = { memory: Number(m[1]), passes: Number(m[2]), parallelism: Number(m[3]) };
  try {
    return timingSafeEqual(
      await argon2id(password, Buffer.from(m[4]!, "base64"), cost, wanted.length),
      wanted,
    );
  } catch {
    return false;
  }
}
