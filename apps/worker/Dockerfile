FROM node:22-alpine AS builder

RUN apk add --no-cache python3 make g++ git
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/worker/package.json ./apps/worker/

RUN pnpm install --frozen-lockfile --filter @askrepo/worker...

COPY packages/shared ./packages/shared
COPY apps/worker ./apps/worker

RUN pnpm --filter @askrepo/shared build && pnpm --filter @askrepo/worker build
RUN pnpm --filter @askrepo/worker --prod deploy /prod/worker

FROM node:22-alpine AS runner

RUN apk add --no-cache git
ENV NODE_ENV=production
WORKDIR /app

COPY --from=builder --chown=node:node /prod/worker ./

USER node

CMD ["node", "dist/index.js"]
