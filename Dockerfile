ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit && npm cache clean --force && mkdir /app/data && chown node:node /app/data
COPY src ./src
COPY web ./web
USER node
ENV HOST=0.0.0.0 PORT=4317
EXPOSE 4317
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s --retries=3 CMD ["node","src/healthcheck.js"]
CMD ["node","src/server.js"]
