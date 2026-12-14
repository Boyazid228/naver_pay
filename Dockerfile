# One image for both apps: the Naver Pay service and the mock Naver Pay server.
FROM node:22-alpine
WORKDIR /app
# postgresql: embedded database for one-container demos (scripts/start-online-demo.sh)
RUN apk add --no-cache postgresql && npm install -g pnpm@10.28.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/naver/package.json packages/naver/
COPY apps/naver-mock/package.json apps/naver-mock/
COPY apps/naver-service/package.json apps/naver-service/
RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json tsconfig.json ./
COPY packages packages
COPY apps apps
COPY scripts scripts
RUN pnpm build

ENV NODE_ENV=production
# Default: the whole online demo in one container (mock + service, plus an embedded
# Postgres when no database is configured). docker-compose.yml overrides the command per app.
CMD ["sh", "scripts/start-online-demo.sh"]
