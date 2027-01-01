FROM node:22-bookworm-slim

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# npm workspaces: one install for core and every plugin under plugins/.
COPY package*.json ./
COPY core/package.json core/
COPY plugins/storage/package.json plugins/storage/
RUN npm install --omit=dev

COPY . .
RUN mkdir -p /app/data
ENV NODE_ENV=production
EXPOSE 3000
# node itself, not "npm start": npm passes Docker's stop signal to a shell that ends without telling node, and
# every bot is cut off at once instead of leaving the server one at a time.
CMD ["node", "core/src/server.js"]
