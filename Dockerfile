# Optional container image. Not required for local use.
# Build:  docker build -t grabber .
# Run:    docker run --rm -p 3000:3000 --tmpfs /tmp:size=2g grabber
# Then open http://localhost:3000

FROM node:22-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@12.22.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN pnpm build && pnpm prune --prod

FROM node:22-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
RUN addgroup -S grabber && adduser -S grabber -G grabber
COPY --from=build --chown=grabber:grabber /app/node_modules ./node_modules
COPY --from=build --chown=grabber:grabber /app/dist ./dist
COPY --chown=grabber:grabber package.json ./
COPY --chown=grabber:grabber server ./server
USER grabber
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O - http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "server/index.js"]
