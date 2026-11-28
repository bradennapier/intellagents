# The app image: the explorer server, the React app and the Ask server module.
# `./intellagents up` builds it. The layout matches the server's defaults:
#   /app/server.mjs and /app/lib   explorer/
#   /app/app                       app/dist (the browser app)
#   /app/server-ai                 app/dist-server (Ask, sign-in)
#   /queries                       queries/ (saved SQL)

FROM node:26.12.0-bookworm-slim AS build
RUN npm install --global pnpm@12.15.0
WORKDIR /src/app
COPY app/package.json app/pnpm-lock.yaml app/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY app/ ./
# server/links.ts imports queries/session_labels.sql at build time.
COPY queries/ /src/queries/
# `pnpm build` also runs the type check. The image skips it: CI and `pnpm build` in a checkout run it.
RUN pnpm exec vite build && pnpm run build:server

FROM node:26.12.0-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --chown=root:root explorer/ ./
COPY --chown=root:root --from=build /src/app/dist ./app
COPY --chown=root:root --from=build /src/app/dist-server ./server-ai
COPY --chown=root:root queries/ /queries/
RUN mkdir -p /var/lib/intelligents && chown node:node /var/lib/intelligents
USER node
EXPOSE 8080
CMD ["node", "/app/server.mjs"]
