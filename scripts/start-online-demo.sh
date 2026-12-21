#!/bin/sh
# Runs the mock Naver Pay and the service in one container behind ONE public URL
# (for hosts like Render that give a single URL per service):
#   <PUBLIC_URL>/             demo shop
#   <PUBLIC_URL>/naver-mock/  mock Naver Pay (payment pages, /naver-mock/__mock dashboard)
# PUBLIC_URL defaults to Render's RENDER_EXTERNAL_URL.
set -e
PUBLIC_URL="${PUBLIC_URL:-${RENDER_EXTERNAL_URL:-http://localhost:${PORT:-3000}}}"
PUBLIC_URL="${PUBLIC_URL%/}"

# NAVER_MOCK=false (set in the host's env, with real NAVER_CLIENT_ID / _SECRET / NAVER_CHAIN_ID):
# talk to the real Naver Pay sandbox instead of the bundled mock.
if [ "$NAVER_MOCK" = "false" ]; then
  REAL_NAVER=1
  unset NAVER_API_BASE_URL NAVER_PAYMENT_PAGE_BASE_URL NAVER_MOCK_PROXY_URL
  : "${NAVER_CLIENT_ID:?NAVER_MOCK=false needs NAVER_CLIENT_ID}"
  : "${NAVER_CLIENT_SECRET:?NAVER_MOCK=false needs NAVER_CLIENT_SECRET}"
  : "${NAVER_CHAIN_ID:?NAVER_MOCK=false needs NAVER_CHAIN_ID}"
else
  REAL_NAVER=
  export MOCK_PORT=4010
  export MOCK_PUBLIC_BASE_PATH=/naver-mock
  export MOCK_SHOP_URL="$PUBLIC_URL/"
  export NAVER_MOCK=true
  export NAVER_MOCK_PROXY_URL=http://127.0.0.1:4010
  export NAVER_API_BASE_URL="${NAVER_API_BASE_URL:-http://127.0.0.1:4010}"
  export NAVER_PAYMENT_PAGE_BASE_URL="${NAVER_PAYMENT_PAGE_BASE_URL:-$PUBLIC_URL/naver-mock}"
fi
export NAVER_RESULT_URL="$PUBLIC_URL/result.html"
export NAVER_SUBSCRIPTION_RESULT_URL="$PUBLIC_URL/result.html?kind=subscription"
if [ -z "$REAL_NAVER" ]; then
  export NAVER_CLIENT_ID="${NAVER_CLIENT_ID:-mock-client-id}"
  export NAVER_CLIENT_SECRET="${NAVER_CLIENT_SECRET:-mock-client-secret}"
  export NAVER_CHAIN_ID="${NAVER_CHAIN_ID:-mock-chain-id}"
fi

# No database configured (e.g. a plain Render Web Service without the Blueprint's Postgres):
# start a throwaway Postgres inside the container. Data is lost on restart, fine for a demo.
if [ -z "$DB_HOST" ] && [ -z "$DATABASE_URL" ]; then
  echo "No DB_HOST / DATABASE_URL: starting embedded Postgres"
  PGBIN="$(dirname "$(command -v initdb 2>/dev/null || ls /usr/libexec/postgresql*/initdb /usr/lib/postgresql/*/bin/initdb 2>/dev/null | head -1)")"
  rm -rf /tmp/pg && mkdir -p /tmp/pg && chown postgres /tmp/pg
  su postgres -s /bin/sh -c "PATH=$PGBIN:\$PATH; initdb -D /tmp/pg/data -U postgres -A trust >/dev/null && pg_ctl -D /tmp/pg/data -o '-h 127.0.0.1 -p 5432 -k /tmp/pg' -l /tmp/pg/log -w start >/dev/null"
  "$PGBIN/psql" -h 127.0.0.1 -U postgres -q -c "CREATE USER payments PASSWORD 'payments'" -c "CREATE DATABASE naver_pay OWNER payments"
  export DB_HOST=127.0.0.1 DB_PORT=5432 DB_USER=payments DB_PASSWORD=payments DB_NAME=naver_pay
fi
export DB_SYNCHRONIZE="${DB_SYNCHRONIZE:-true}"
if [ -n "$REAL_NAVER" ]; then
  export NAVER_TIMEOUT_MS=60000   # Naver asks for 60s; the 5s demo value would break real approvals
else
  export NAVER_TIMEOUT_MS="${NAVER_TIMEOUT_MS:-5000}"
fi
export NAVER_SUBSCRIPTION_SCHEDULER="${NAVER_SUBSCRIPTION_SCHEDULER:-true}"
export NAVER_SUBSCRIPTION_POLL_MS="${NAVER_SUBSCRIPTION_POLL_MS:-10000}"
export NAVER_SUBSCRIPTION_RETRY_DELAY_MS="${NAVER_SUBSCRIPTION_RETRY_DELAY_MS:-60000}"

if [ -n "$REAL_NAVER" ]; then
  echo "Online demo: $PUBLIC_URL  (REAL Naver Pay sandbox, no mock)"
else
  echo "Online demo: $PUBLIC_URL  (mock: $PUBLIC_URL/naver-mock/__mock)"
  node apps/naver-mock/dist/main.js &
fi
exec node apps/naver-service/dist/main.js
