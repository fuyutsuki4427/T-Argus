FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force && mkdir /app/data && chown node:node /app/data
COPY src ./src
COPY web ./web
USER node
ENV HOST=0.0.0.0 PORT=4317
EXPOSE 4317
CMD ["node","src/server.js"]
