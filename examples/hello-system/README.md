# hello-system

The smallest complete system that integrates with Atrium, in plain `node:http` and about 150 lines
([`src/app.ts`](src/app.ts)). Copy it, or read it next to [INTEGRATING.md](../../docs/INTEGRATING.md).

It has:

- a manifest at `/.well-known/atrium.json`, built with `defineManifest`;
- `/api/health` (public, `health@1`);
- one page, `/`, that only Atrium may frame (when `ATRIUM_URL` is set);
- its own capability `hello.greeting@1` at `/api/greeting` and the registry's `search@1` at `/api/atrium/search`,
  both behind a bearer token;
- the event `hello.greeted@1` declared (events are delivered from milestone M5).

## Run

```bash
HELLO_TOKEN=devtoken ATRIUM_URL=https://atrium.example.com pnpm hello
```

```bash
pnpm atrium check http://127.0.0.1:4100 --token devtoken --atrium-origin https://atrium.example.com
```

| Variable      | Default            | Meaning                                       |
| ------------- | ------------------ | --------------------------------------------- |
| `PORT`        | 4100               | Port                                          |
| `HOST`        | 127.0.0.1          | Interface                                     |
| `PUBLIC_URL`  | `http://HOST:PORT` | The URL users reach it at (its `baseUrl`)     |
| `HELLO_TOKEN` | random, printed    | The bearer token its capabilities accept      |
| `ATRIUM_URL`  | unset              | Atrium's URL; allows Atrium to frame the page |
