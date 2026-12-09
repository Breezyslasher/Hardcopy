# syntax=docker/dockerfile:1

# ---- web ----
FROM node:22-bookworm-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# ---- server ----
FROM node:22-bookworm-slim AS build
WORKDIR /app/server
# Toolchain for better-sqlite3 when no prebuilt binary matches the platform.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server/ ./
RUN npm run build && npm prune --omit=dev

# ---- runtime ----
FROM node:22-bookworm-slim
# gosu drops privileges from the entrypoint after it fixes the data volume.
RUN apt-get update && apt-get install -y --no-install-recommends gosu \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    HARDCOPY_DATA_DIR=/data \
    PORT=8080
WORKDIR /app/server
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/server/drizzle ./drizzle
COPY --from=build /app/server/package.json ./
COPY --from=web /app/web/dist /app/web/dist
COPY docker/entrypoint.sh /entrypoint.sh
RUN mkdir -p /data && chown node:node /data && chmod +x /entrypoint.sh
# Starts as root so the entrypoint can make a bind-mounted /data writable, then
# steps down to PUID:PGID (default 1000:1000, the node user) to run the server.
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "dist/index.js"]
