FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
COPY worker/src ./worker/src
COPY web ./web
USER node
EXPOSE 8080
CMD ["node", "web/server.cjs"]
