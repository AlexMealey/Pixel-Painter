# syntax=docker/dockerfile:1
# Pixel Painter: one container serving the PWA, the JSON API and the sync WebSocket on port 8080.

# ---------------------------------------------------------------- build
FROM node:22-alpine AS build
WORKDIR /src
# toolchain only in case a native module has no prebuilt binary for this platform
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/mc/package.json packages/mc/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY packages/mc packages/mc
COPY apps/web apps/web
COPY apps/server apps/server
RUN npm run build -w @pp/web && npm run build -w @pp/server
# runtime folder: the bundled server, the built PWA, and only the two native modules the bundle leaves out
RUN mkdir -p /out/public \
 && cp apps/server/dist/server.mjs apps/server/dist/server.mjs.map /out/ \
 && cp -r apps/web/dist/. /out/public/ \
 && node -e "const d=require('./apps/server/package.json').dependencies; require('fs').writeFileSync('/out/package.json', JSON.stringify({name:'pixel-painter',private:true,type:'module',dependencies:{'better-sqlite3':d['better-sqlite3'],'@node-rs/argon2':d['@node-rs/argon2']}},null,1))" \
 && cd /out && npm install --omit=dev --no-audit --no-fund && npm cache clean --force

# ---------------------------------------------------------------- runtime
FROM node:22-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    STATIC_DIR=/app/public
WORKDIR /app
COPY --from=build --chown=root:root /out/ ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1
CMD ["node", "--enable-source-maps", "server.mjs"]
