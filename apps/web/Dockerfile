FROM node:22-alpine AS builder

RUN corepack enable && corepack prepare pnpm@9.15.4 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/web/package.json ./apps/web/

RUN pnpm install --frozen-lockfile --filter @askrepo/web...

COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

ARG VITE_API_URL=http://localhost:3001
ARG VITE_EXAMPLE_REPOS=https://github.com/honojs/hono,https://github.com/colinhacks/zod,https://github.com/expressjs/express

ENV VITE_API_URL=${VITE_API_URL}
ENV VITE_EXAMPLE_REPOS=${VITE_EXAMPLE_REPOS}

RUN pnpm --filter @askrepo/shared build && pnpm --filter @askrepo/web build

FROM nginx:1.27-alpine AS runner

COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
