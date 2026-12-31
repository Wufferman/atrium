# syntax=docker/dockerfile:1
# Atrium: docker build -t atrium .            (the default target)
# Example system for the demo profile: docker build --target hello -t atrium-hello .

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /src
RUN corepack enable
# Dependencies first, so they are cached while only source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contract/package.json packages/contract/
COPY packages/sdk/package.json packages/sdk/
COPY packages/cli/package.json packages/cli/
COPY examples/hello-system/package.json examples/hello-system/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @atrium/web run build \
 && pnpm --filter @atrium/server run build \
 && pnpm --filter @atrium/server deploy --prod --legacy /out \
 && cp -r apps/server/dist /out/dist \
 && cp -r apps/web/dist /out/web \
 && pnpm --filter @atrium/server exec esbuild ../../examples/hello-system/src/main.ts --bundle --platform=node \
      --target=node24 --format=esm --outfile=/hello/main.mjs \
      "--banner:js=import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" \
 && pnpm --filter @atrium/server exec esbuild ../../packages/cli/src/bin.ts --bundle --platform=node \
      --target=node24 --format=esm --outfile=/cli/atrium.mjs \
      "--banner:js=import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS hello
WORKDIR /app
COPY --from=build /hello/main.mjs ./main.mjs
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4100
USER node
EXPOSE 4100
CMD ["node", "main.mjs"]

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS atrium
LABEL org.opencontainers.image.title="Atrium" \
      org.opencontainers.image.description="One place for your organisation's systems" \
      org.opencontainers.image.source="https://github.com/Wufferman/atrium" \
      org.opencontainers.image.licenses="Apache-2.0"
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/dist ./dist
COPY --from=build /out/web ./web
# The conformance check, so it runs without installing anything: docker run --rm <image> atrium check <url>
COPY --from=build /cli/atrium.mjs /opt/atrium-cli/atrium.mjs
RUN printf '#!/bin/sh\nexec node /opt/atrium-cli/atrium.mjs "$@"\n' > /usr/local/bin/atrium && chmod +x /usr/local/bin/atrium
RUN mkdir -p /data && chown node:node /data
# Memory: a small young generation (2 MB semi-spaces instead of 16) and two malloc arenas keep a quiet server
# around 90-100 MB instead of peaking 30-40 MB higher; old-space (the real data) is not capped.
ENV NODE_OPTIONS="--max-semi-space-size=2" MALLOC_ARENA_MAX=2
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    ATRIUM_DATA_DIR=/data \
    ATRIUM_WEB_DIST=/app/web
# Runs as an unprivileged user; the database (SQLite) and keys live in /data unless ATRIUM_DATABASE points elsewhere.
USER node
VOLUME ["/data"]
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
