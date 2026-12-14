import { createMockServer } from './server.js';
import { MockStore } from './store.js';

const port = Number(process.env.MOCK_PORT ?? process.env.PORT ?? 4010);
const server = createMockServer(new MockStore(), {
  ...(process.env.MOCK_CLIENT_ID ? { clientId: process.env.MOCK_CLIENT_ID } : {}),
  ...(process.env.MOCK_CLIENT_SECRET ? { clientSecret: process.env.MOCK_CLIENT_SECRET } : {}),
  ...(process.env.MOCK_CHAIN_ID ? { chainId: process.env.MOCK_CHAIN_ID } : {}),
  timeoutMs: Number(process.env.MOCK_TIMEOUT_MS ?? 15_000),
  latencyMs: Number(process.env.MOCK_LATENCY_MS ?? 100),
});

server.listen(port, () => {
  console.log(`Mock Naver Pay on http://localhost:${port}`);
  console.log(`  API:        http://localhost:${port}/naverpay-partner/naverpay/payments/...`);
  console.log(`  Pay page:   http://localhost:${port}/payments/{reserveId}`);
  console.log(`  Dashboard:  http://localhost:${port}/__mock`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => server.close(() => process.exit(0)));
