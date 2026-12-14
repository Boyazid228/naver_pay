#!/bin/sh
# Runs the mock Naver Pay and the service in one container behind ONE public URL
# (for hosts like Render that give a single URL per service):
#   <PUBLIC_URL>/             demo shop
#   <PUBLIC_URL>/naver-mock/  mock Naver Pay (payment pages, /naver-mock/__mock dashboard)
# PUBLIC_URL defaults to Render's RENDER_EXTERNAL_URL.
set -e
PUBLIC_URL="${PUBLIC_URL:-${RENDER_EXTERNAL_URL:-http://localhost:${PORT:-3000}}}"
PUBLIC_URL="${PUBLIC_URL%/}"

export MOCK_PORT=4010
export MOCK_PUBLIC_BASE_PATH=/naver-mock
export NAVER_MOCK=true
export NAVER_MOCK_PROXY_URL=http://127.0.0.1:4010
export NAVER_API_BASE_URL="${NAVER_API_BASE_URL:-http://127.0.0.1:4010}"
export NAVER_PAYMENT_PAGE_BASE_URL="${NAVER_PAYMENT_PAGE_BASE_URL:-$PUBLIC_URL/naver-mock}"
export NAVER_RESULT_URL="$PUBLIC_URL/result.html"
export NAVER_SUBSCRIPTION_RESULT_URL="$PUBLIC_URL/result.html?kind=subscription"
export NAVER_CLIENT_ID="${NAVER_CLIENT_ID:-mock-client-id}"
export NAVER_CLIENT_SECRET="${NAVER_CLIENT_SECRET:-mock-client-secret}"
export NAVER_CHAIN_ID="${NAVER_CHAIN_ID:-mock-chain-id}"

echo "Online demo: $PUBLIC_URL  (mock: $PUBLIC_URL/naver-mock/__mock)"
node apps/naver-mock/dist/main.js &
exec node apps/naver-service/dist/main.js
