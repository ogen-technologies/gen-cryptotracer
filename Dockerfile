FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/core/package.json packages/core/package.json
COPY vendor/gen-vue/ vendor/gen-vue/
RUN npm ci --no-audit --fund=false
COPY . .
RUN npm run build
RUN npm prune --omit=dev --no-audit --fund=false
FROM base
LABEL org.opencontainers.image.version="1.1.0"
ENV NODE_ENV=production BIND_HOST=0.0.0.0 PORT=4173
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/LICENSE /app/THIRD_PARTY_NOTICES.md ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/server ./apps/server
COPY --from=build --chown=node:node /app/packages/core ./packages/core
COPY --from=build --chown=node:node /app/dist/web ./dist/web
RUN mkdir -p /app/exports && chown node:node /app/exports
USER node
CMD ["node","apps/server/main.ts"]
