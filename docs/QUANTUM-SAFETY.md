# Quantum safety

A large enough quantum computer would break today's public-key cryptography: RSA and elliptic-curve signatures and
key exchanges (Shor's algorithm). It would not break symmetric cryptography or hashes, such as AES, HMAC, SHA-256 or
Argon2, at the sizes Atrium uses: Grover's algorithm at most halves their strength, and 256-bit keys keep 128 bits.

Two threats follow from that:

- **Harvest now, decrypt later.** Someone records encrypted traffic today and decrypts it once they have a quantum
  computer. Only quantum-safe key exchange in TLS protects against this, and it matters today.
- **Forged signatures.** Once such a computer exists, an RSA signature can be forged. Atrium's tokens live 5 to 10
  minutes, so this matters only from then on, but the change has to be in place before then.

## What Atrium does

| What                                                         | How it is protected                                                                                                                                                                              | Quantum safe                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Traffic between browsers, Atrium and systems                 | TLS 1.3 with the hybrid key exchange X25519MLKEM768 (ML-KEM, FIPS 203, together with X25519). Node 24 negotiates it by default as server and client, and so do Caddy 2.10+ and current browsers. | Yes, with Node 24 and a current proxy (below) |
| Capability tokens, MCP gateway tokens, event signatures      | ML-DSA-65 (FIPS 204) for every system whose manifest lists it in `tokenSigning`; RS256 for the others.                                                                                           | Yes, for systems that list `ML-DSA-65`        |
| Connecting a system (the consent proof)                      | HMAC-SHA256 challenge and response keyed with the connect token's SHA-256.                                                                                                                       | Yes (symmetric)                               |
| A system's client secret                                     | 256 bits, random or derived from the connect token with HMAC-SHA256; compared in constant time.                                                                                                  | Yes (symmetric)                               |
| Tokens for MCP clients (Claude, ChatGPT and others)          | Opaque random references Atrium looks up: nothing is signed, so nothing can be forged.                                                                                                           | Yes                                           |
| Sessions, connect tokens, personal tokens                    | 256-bit random values, stored as SHA-256.                                                                                                                                                        | Yes (symmetric)                               |
| Passwords                                                    | Argon2id.                                                                                                                                                                                        | Yes                                           |
| Two-step sign-in                                             | TOTP (RFC 6238, HMAC-SHA1, as authenticator apps expect), codes valid 30 seconds and used once.                                                                                                  | Yes (symmetric; HMAC-SHA1 is not broken)      |
| Sign-in to systems through Atrium (OpenID Connect ID tokens) | RS256.                                                                                                                                                                                           | **Not yet**: see below                        |
| Sign-in to Atrium through Entra ID, Google, Keycloak         | The identity provider's signature (RS256 in practice).                                                                                                                                           | Up to that provider                           |

### Why OpenID Connect sign-in stays RS256 for now

ID tokens are read by the sign-in library in each system and in products like Grafana or Gitea, not by Atrium's SDK.
Few of them verify ML-DSA yet: its JOSE algorithm names (`ML-DSA-44`, `-65`, `-87`) are new. Atrium keeps
that key RS256, and keeps the provider's JWKS (`/oidc/jwks`) RS256-only, because some libraries reject a key set with
a key type they do not know. An ID token is used once, within a minute of being issued, so recording it gains an
attacker nothing later; the risk is forgery once quantum computers exist. Atrium will offer ML-DSA ID tokens per
system (through the manifest, like `tokenSigning`) once sign-in libraries support them.

## For a system: accept only quantum-safe tokens

List the algorithm in the manifest and run Node 24.7 or later:

```ts
defineManifest({ /* … */ tokenSigning: ["ML-DSA-65"] });
```

Atrium then signs every capability token, MCP call and event for the system with ML-DSA-65, and `createAtrium` (or
`verifyAtriumToken` and `verifyAtriumEvent` given `algorithms: manifest.tokenSigning`) refuses anything else.
`defineManifest` fails at start-up on an older Node, rather than refusing every token later. While moving over, list
both, `["ML-DSA-65", "RS256"]`: on Node 24.7 or later Atrium signs ML-DSA-65 (and the system still accepts RS256); on
an older Node, `defineManifest` leaves ML-DSA-65 out of the manifest it serves, so Atrium signs RS256 until the system
runs on a Node that can verify ML-DSA-65. Without `tokenSigning`, a
system gets RS256 as before, so existing systems keep working.

In ASP.NET Core ([Atrium.AspNetCore](../sdks/dotnet/README.md)), ML-DSA-65 needs .NET 10 from Microsoft and
OpenSSL 3.5 or later on Linux, such as the `mcr.microsoft.com/dotnet/aspnet:10.0-alpine` image; it behaves the same
way as the Node SDK (`AtriumAlgorithms.MlDsaSupported` says which applies). Its tests run the ML-DSA-65 path in that image.

Atrium publishes both public keys at `<ATRIUM_URL>/.well-known/atrium-jwks.json`; the SDK reads them there. An
ML-DSA-65 token is about 4.4 KB instead of about 0.7 KB, which fits within the request header limits of common servers
(8 to 16 KB).

Systems in other languages need a JOSE library with ML-DSA (for example jose for JavaScript, or libraries built on
liboqs); until they have one, they leave `tokenSigning` out.

## For an operator

- **Run Atrium on Node 24.7 or later.** The Docker image does. On an older Node, Atrium cannot make its ML-DSA-65 key,
  signs RS256 for everyone, and refuses to sign for a system that accepts ML-DSA-65 only (it says so in the error).
- **Use a TLS proxy that negotiates X25519MLKEM768.** Caddy 2.10 and later (the compose stack's `caddy:2-alpine`),
  Traefik built with Go 1.24 or later, and nginx or HAProxy with OpenSSL 3.5 or later do it by default. Check a site with
  `openssl s_client -connect atrium.example.com:443 -groups X25519MLKEM768` (OpenSSL 3.5+), or in Chrome's developer
  tools under Security, which shows the key exchange.
- **Systems behind the proxy**: Atrium's own requests to systems use Node's TLS, which negotiates X25519MLKEM768 with
  any server that offers it.
- **Back up the database as before.** The ML-DSA-65 key is kept there with the RSA key.
