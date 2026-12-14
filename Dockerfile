# One image for both apps: the Naver Pay service and the mock Naver Pay server.
FROM node:22-alpine
WORKDIR /app
RUN npm install -g pnpm@10.28.0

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
CMD ["node", "apps/naver-service/dist/main.js"]
