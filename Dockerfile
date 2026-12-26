# Stage 1: Build React client
FROM node:22-alpine AS client-build
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# Stage 2: Production Node 22 server serving API, WS, and built frontend
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001

COPY server/package*.json ./server/
RUN npm ci --omit=dev --prefix server
COPY server/src ./server/src
COPY --from=client-build /app/client/dist ./client/dist

EXPOSE 3001
CMD ["node", "--no-warnings", "server/src/index.js"]
