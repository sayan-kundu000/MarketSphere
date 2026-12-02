FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY apps/worker/package.json apps/worker/
RUN npm ci --workspace=@marketsphere/shared --workspace=@marketsphere/worker --include-workspace-dev || npm install --workspace=@marketsphere/shared --workspace=@marketsphere/worker
COPY packages/shared packages/shared
COPY apps/worker apps/worker
RUN npm run build --workspace=packages/shared && npm run build --workspace=apps/worker

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared ./packages/shared
COPY --from=builder /app/apps/worker/package.json ./apps/worker/
COPY --from=builder /app/apps/worker/dist ./apps/worker/dist
CMD ["node", "apps/worker/dist/worker.js"]
