import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { BASE_PATH, dashboard, notFoundPage, paymentPage, recurrentPage } from './pages.js';
import { MockStore, fail, type ApiResult, type Fault } from './store.js';

export interface MockOptions {
  /** If set, X-Naver-Client-Id / Secret / Chain-Id must match; otherwise any non-empty values are accepted. */
  clientId?: string;
  clientSecret?: string;
  chainId?: string;
  /** How long a `timeout` fault holds the answer (longer than the client's NAVER_TIMEOUT_MS). */
  timeoutMs: number;
  /** Added to every API call, to feel like a network. */
  latencyMs: number;
}

const API_PREFIX = '/naverpay-partner/naverpay/payments';

type Handler = (store: MockStore, input: Record<string, unknown>, form: Record<string, string>, path: string) => ApiResult;

/** Naver API routes. JSON vs form-encoded matches the real API. */
const ROUTES: Array<{ match: RegExp; handler: Handler }> = [
  { match: /^\/v2\/reserve$/, handler: (s, json) => s.reserve(json) },
  { match: /^\/v2\.2\/apply\/payment$/, handler: (s, _j, form) => s.applyPayment(form) },
  { match: /^\/v1\/cancel$/, handler: (s, _j, form) => s.cancel(form) },
  {
    match: /^\/v2\.3\/list\/history\/([^/]+)$/,
    handler: (s, json, _f, path) => s.history(decodeURIComponent(path.match(/history\/([^/]+)$/)![1]!), json),
  },
  { match: /^\/v2\.3\/list\/history$/, handler: (s, json) => s.historyByTime(json) },
  { match: /^\/recurrent\/regist\/v1\/reserve$/, handler: (s, _j, form) => s.recurrentRegisterReserve(form) },
  { match: /^\/recurrent\/regist\/v1\/approval$/, handler: (s, _j, form) => s.recurrentRegisterApprove(form) },
  { match: /^\/recurrent\/pay\/v3\/reserve$/, handler: (s, _j, form) => s.recurrentPayReserve(form) },
  { match: /^\/recurrent\/pay\/v3\/approval$/, handler: (s, _j, form) => s.recurrentPayApprove(form) },
  { match: /^\/recurrent\/expire\/v1\/request$/, handler: (s, _j, form) => s.recurrentExpire(form) },
  { match: /^\/recurrent\/v1\/list$/, handler: (s, json) => s.recurrentList(json) },
];

export function createMockServer(store: MockStore, options: MockOptions): Server {
  return createServer(createMockHandler(store, options));
}

/** The mock as a plain Node request handler. */
export function createMockHandler(store: MockStore, options: MockOptions): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    handle(store, options, req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, { code: 'InternalError', message: String(err) });
    });
  };
}

async function handle(store: MockStore, options: MockOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://mock');
  // Served under a prefix (MOCK_PUBLIC_BASE_PATH): accept both prefixed and bare paths.
  const path = BASE_PATH && url.pathname.startsWith(`${BASE_PATH}/`) ? url.pathname.slice(BASE_PATH.length) : url.pathname;
  const raw = await readBody(req);

  if (req.method === 'GET' && (path === '/' || path === '/health')) {
    if (path === '/health') return send(res, 200, { status: 'ok' });
    return redirectTo(res, `${BASE_PATH}/__mock`);
  }

  // ---- Naver partner API ----
  if (path.startsWith(API_PREFIX)) {
    if (req.method !== 'POST') return send(res, 405, { code: 'MethodNotAllowed', message: 'POST only' });
    return api(store, options, req, res, path.slice(API_PREFIX.length), raw);
  }

  // ---- Fake payment / registration pages (what test-m.pay.naver.com shows) ----
  const recurrentPageMatch = path.match(/^\/payments\/recurrent\/([^/]+)$/);
  if (recurrentPageMatch) {
    const reserveId = decodeURIComponent(recurrentPageMatch[1]!);
    if (req.method === 'POST') {
      const next = store.completeRecurrentPage(reserveId, new URLSearchParams(raw).get('action') ?? 'register');
      return next ? redirectTo(res, next) : html(res, 404, notFoundPage('등록 예약을 찾을 수 없습니다'));
    }
    const r = store.recurrentReservations.get(reserveId);
    return r ? html(res, 200, recurrentPage(r)) : html(res, 404, notFoundPage('등록 예약을 찾을 수 없습니다'));
  }
  const paymentPageMatch = path.match(/^\/payments\/([^/]+)$/);
  if (paymentPageMatch) {
    const reserveId = decodeURIComponent(paymentPageMatch[1]!);
    if (req.method === 'POST') {
      const next = store.completePaymentPage(reserveId, new URLSearchParams(raw).get('action') ?? 'pay');
      return next ? redirectTo(res, next) : html(res, 404, notFoundPage('결제 예약을 찾을 수 없습니다'));
    }
    const r = store.reservations.get(reserveId);
    return r ? html(res, 200, paymentPage(r)) : html(res, 404, notFoundPage('결제 예약을 찾을 수 없습니다'));
  }

  // ---- Mock control panel ----
  if (path === '/__mock' && req.method === 'GET') return html(res, 200, dashboard(store));
  if (path === '/__mock/state' && req.method === 'GET') {
    return send(res, 200, {
      reservations: [...store.reservations.values()],
      payments: [...store.payments.values()],
      recurrentReservations: [...store.recurrentReservations.values()],
      recurrents: [...store.recurrents.values()],
      faults: store.faults,
      log: store.log,
    });
  }
  if (req.method === 'POST' && path.startsWith('/__mock/')) {
    const params = parseInput(req, raw);
    const back = () => (wantsJson(req) ? send(res, 200, { ok: true }) : redirectTo(res, `${BASE_PATH}/__mock`));
    if (path === '/__mock/reset') {
      store.reset();
      return back();
    }
    if (path === '/__mock/faults') {
      const type = String(params.type ?? 'timeout') as Fault['type'];
      if (!['timeout', 'http503', 'maintenance'].includes(type)) return send(res, 400, { error: 'type must be timeout | http503 | maintenance' });
      store.faults.push({ id: Date.now(), type, match: String(params.match ?? '') });
      return back();
    }
    const rec = path.match(/^\/__mock\/recurrent\/([^/]+)\/(user-cancel|decline-next)$/);
    if (rec) {
      const r = store.recurrents.get(decodeURIComponent(rec[1]!));
      if (!r) return send(res, 404, { error: 'recurrentId not found' });
      if (rec[2] === 'user-cancel') store.expireRecurrent(r, '1', '구매자가 네이버페이 앱에서 해지');
      else {
        r.declineNext += 1;
        if (params.code) r.declineCode = String(params.code);
      }
      return back();
    }
  }

  return send(res, 404, { code: 'NotFound', message: `No route for ${req.method} ${path}` });
}

async function api(
  store: MockStore,
  options: MockOptions,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  raw: string,
): Promise<void> {
  const header = (name: string) => {
    const v = req.headers[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };
  const clientId = header('X-Naver-Client-Id');
  const secret = header('X-Naver-Client-Secret');
  const chainId = header('X-NaverPay-Chain-Id');
  const idemKey = header('X-NaverPay-Idempotency-Key');
  const log = (status: number, code: string, note?: string) =>
    store.addLog({ path, status, code, ...(idemKey ? { idempotencyKey: idemKey } : {}), ...(note ? { note } : {}) });

  if (options.latencyMs > 0) await sleep(options.latencyMs);

  const badCreds =
    !clientId ||
    !secret ||
    !chainId ||
    (options.clientId && clientId !== options.clientId) ||
    (options.clientSecret && secret !== options.clientSecret) ||
    (options.chainId && chainId !== options.chainId);
  if (badCreds) {
    log(401, 'Unauthorized');
    return send(res, 401, { code: 'Unauthorized', message: '인증 정보가 올바르지 않습니다.' });
  }
  if (idemKey && (idemKey.length > 64 || !/^[A-Za-z0-9_-]+$/.test(idemKey))) {
    log(400, 'InvalidParameter', 'bad idempotency key');
    return send(res, 400, { code: 'InvalidParameter', message: 'X-NaverPay-Idempotency-Key 형식 오류' });
  }

  // Idempotent replay: Naver answers 409 with the first response.
  const idemStoreKey = idemKey ? `${clientId}:${idemKey}` : undefined;
  const seen = idemStoreKey ? store.idempotency.get(idemStoreKey) : undefined;
  if (seen) {
    log(409, seen.result.body.code, 'idempotent replay of the first response');
    return send(res, 409, seen.result.body, idemKey);
  }

  const route = ROUTES.find((r) => r.match.test(path));
  if (!route) {
    log(404, 'NotFound');
    return send(res, 404, { code: 'NotFound', message: `Unknown API ${path}` });
  }

  const fault = store.takeFault(path);
  if (fault?.type === 'http503') {
    log(503, 'ServiceUnavailable', 'injected fault');
    return send(res, 503, { code: 'ServiceUnavailable', message: 'Service Unavailable' });
  }
  if (fault?.type === 'maintenance') {
    log(200, 'MaintenanceOngoing', 'injected fault');
    return send(res, 200, { code: 'MaintenanceOngoing', message: '시스템 점검 중입니다.' });
  }

  const json = isJson(req) ? safeJson(raw) : {};
  const form = Object.fromEntries(new URLSearchParams(isJson(req) ? '' : raw));
  let result: ApiResult;
  try {
    result = route.handler(store, json ?? {}, form, path);
  } catch (err) {
    result = fail('InvalidParameter', String(err));
  }
  if (json === undefined) result = fail('InvalidParameter', '요청 본문이 올바른 JSON이 아닙니다.');

  // Like Naver: the request is processed and remembered even if the caller never sees the answer.
  if (idemStoreKey) store.idempotency.set(idemStoreKey, { path, result });

  if (fault?.type === 'timeout') {
    log(result.status, result.body.code, `injected timeout: processed, answering after ${options.timeoutMs} ms`);
    await sleep(options.timeoutMs);
    if (!res.destroyed) send(res, result.status, result.body, idemKey);
    return;
  }
  log(result.status, result.body.code);
  return send(res, result.status, result.body, idemKey);
}

function send(res: ServerResponse, status: number, body: unknown, idemKey?: string): void {
  const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (idemKey) headers['X-NaverPay-Idempotency-Key'] = idemKey;
  res.writeHead(status, headers).end(JSON.stringify(body));
}

function html(res: ServerResponse, status: number, body: string): void {
  // no-store: the dashboard must never come back from the browser cache (back button) with stale faults.
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(body);
}

function redirectTo(res: ServerResponse, location: string): void {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' }).end();
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const isJson = (req: IncomingMessage) => (req.headers['content-type'] ?? '').includes('application/json');
const wantsJson = (req: IncomingMessage) => (req.headers.accept ?? '').includes('application/json');

function parseInput(req: IncomingMessage, raw: string): Record<string, unknown> {
  return isJson(req) ? (safeJson(raw) ?? {}) : Object.fromEntries(new URLSearchParams(raw));
}

function safeJson(raw: string): Record<string, unknown> | undefined {
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
