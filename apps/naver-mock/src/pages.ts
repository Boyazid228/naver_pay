import type { Fault, LogEntry, MockStore, RecurrentReservation, Reservation } from './store.js';

/**
 * Public path prefix when the mock is served under another app, e.g. `/naver-mock`
 * (see apps/naver-service/src/demo/mock-proxy.ts). Empty when it runs on its own port.
 */
export const BASE_PATH = (process.env.MOCK_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '');

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const won = (n: number) => `${n.toLocaleString('ko-KR')}원`;

const STYLE = `
  :root { --green:#03c75a; --ink:#1e1e23; --muted:#7b7d85; --line:#e6e8eb; --bg:#f4f5f7; --red:#e5484d; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif; background:var(--bg); color:var(--ink); }
  header { background:var(--green); color:#fff; padding:14px 20px; font-weight:800; font-size:18px; display:flex; gap:10px; align-items:center; }
  header .tag { font-size:11px; font-weight:700; background:rgba(0,0,0,.18); border-radius:4px; padding:2px 6px; }
  main { max-width:480px; margin:24px auto; padding:0 16px; }
  .card { background:#fff; border-radius:14px; padding:20px; box-shadow:0 1px 3px rgba(0,0,0,.06); margin-bottom:14px; }
  .row { display:flex; justify-content:space-between; padding:6px 0; color:var(--muted); font-size:14px; }
  .row b { color:var(--ink); }
  .amount { font-size:28px; font-weight:800; margin:6px 0 2px; }
  button { width:100%; border:0; border-radius:10px; padding:14px; font-size:16px; font-weight:700; cursor:pointer; margin-top:8px; }
  .primary { background:var(--green); color:#fff; }
  .ghost { background:#fff; border:1px solid var(--line); color:var(--ink); }
  .small { font-size:13px; padding:10px; font-weight:600; }
  .warn { color:var(--red); }
  h3 { margin:0 0 6px; font-size:14px; color:var(--muted); font-weight:700; }
  .note { font-size:12px; color:var(--muted); margin-top:8px; line-height:1.5; }
  .method { display:flex; gap:10px; align-items:center; border:2px solid var(--green); border-radius:10px; padding:12px; font-weight:700; }
  .method span { font-size:12px; color:var(--muted); font-weight:500; }
`;

function layout(title: string, body: string, wide = false): string {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${STYLE}${wide ? 'main{max-width:1100px}' : ''}</style></head>
<body><header>N Pay <span class="tag">MOCK · 테스트 환경</span></header><main>${body}</main></body></html>`;
}

export function notFoundPage(what: string): string {
  return layout('Not found', `<div class="card"><h2>${esc(what)}</h2><p class="note">예약 번호를 찾을 수 없습니다. (mock 서버를 재시작하면 데이터가 초기화됩니다)</p></div>`);
}

export function paymentPage(r: Reservation): string {
  const action = `${BASE_PATH}/payments/${encodeURIComponent(r.reserveId)}`;
  const btn = (value: string, label: string, cls = 'ghost small') =>
    `<form method="post" action="${action}"><input type="hidden" name="action" value="${value}"><button class="${cls}">${label}</button></form>`;
  return layout(
    '네이버페이 결제',
    `<div class="card">
      <h3>${esc(MERCHANT_NAME)}</h3>
      <div>${esc(r.productName)}</div>
      <div class="amount">${won(r.totalPayAmount)}</div>
      <div class="row"><span>주문번호</span><b>${esc(r.merchantPayKey)}</b></div>
      <div class="row"><span>결제 예약 ID</span><b>${esc(r.reserveId)}</b></div>
    </div>
    <div class="card">
      <h3>결제수단</h3>
      <div class="method">💳 네이버페이 카드 <span>1234-****-****-5678</span></div>
      ${btn('pay', `${won(r.totalPayAmount)} 결제하기`, 'primary')}
      ${btn('user_cancel', '결제 취소 (창 닫기)', 'ghost')}
    </div>
    <div class="card">
      <h3>테스트 시나리오</h3>
      ${btn('decline_at_approval', '❌ 승인 단계에서 카드 거절 (apply → Fail)')}
      ${btn('tamper_amount', '⚠️ 금액 위변조: 승인 금액이 주문과 다름')}
      ${btn('under_age', '🔞 미성년자 한도 초과 (UnderAgeAmountLimit)')}
      ${btn('time_expired', '⏰ 결제 시간 초과 (TimeExpired)')}
      <p class="note">실제 네이버페이 화면이 아닌 데모용 mock 화면입니다. 버튼을 누르면 네이버와 같은 방식으로 가맹점 returnUrl로 리다이렉트됩니다.</p>
    </div>`,
  );
}

export function recurrentPage(r: RecurrentReservation): string {
  const action = `${BASE_PATH}/payments/recurrent/${encodeURIComponent(r.reserveId)}`;
  const btn = (value: string, label: string, cls: string) =>
    `<form method="post" action="${action}"><input type="hidden" name="action" value="${value}"><button class="${cls}">${label}</button></form>`;
  return layout(
    '네이버페이 자동결제 등록',
    `<div class="card">
      <h3>${esc(MERCHANT_NAME)} · 정기결제 등록</h3>
      <div>${esc(r.productName)}</div>
      <div class="amount">${won(r.totalPayAmount)} <span style="font-size:14px;color:var(--muted)">/ 회 (예상)</span></div>
      <div class="row"><span>상품 코드</span><b>${esc(r.productCode)}</b></div>
      <div class="row"><span>등록 예약 번호</span><b>${esc(r.reserveId)}</b></div>
      <p class="note">지금은 결제되지 않습니다. 등록 후 가맹점이 정해진 날짜에 자동으로 결제합니다.</p>
    </div>
    <div class="card">
      <h3>결제수단</h3>
      <div class="method">💳 네이버페이 카드 <span>1234-****-****-5678</span></div>
      ${btn('register', '자동결제 등록하기', 'primary')}
      ${btn('user_cancel', '등록 취소 (창 닫기)', 'ghost')}
      <p class="note">같은 사용자·같은 상품 코드로 이미 유효한 등록이 있으면 네이버처럼 <b>DataExist</b>로 돌아갑니다.</p>
    </div>`,
  );
}

const STARTED_AT = new Date().toISOString();
/** Set when the mock runs next to the demo shop: resetting only the mock would leave the shop's DB out of sync. */
const SHOP_URL = process.env.MOCK_SHOP_URL ?? '';
const MERCHANT_NAME = 'Mock Shop (테스트 가맹점)';

export function dashboard(store: MockStore): string {
  const rows = (cells: string[][]) => cells.map((c) => `<tr>${c.map((v) => `<td>${v}</td>`).join('')}</tr>`).join('');
  const form = (action: string, fields: Record<string, string>, label: string, cls = 'ghost small') =>
    `<form method="post" action="${BASE_PATH}${action}" style="display:inline">${Object.entries(fields)
      .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
      .join('')}<button class="${cls}" style="width:auto;margin:2px">${label}</button></form>`;

  const payments = [...store.payments.values()].reverse().slice(0, 30);
  const recurrents = [...store.recurrents.values()].reverse();
  const faultRows = store.faults.map((f: Fault) => `<li>${esc(f.type)} — next call matching <code>${esc(f.match || '*')}</code></li>`).join('');

  return layout(
    'Mock Naver Pay — dashboard',
    `<style>table{width:100%;border-collapse:collapse;font-size:12px}td,th{border-bottom:1px solid var(--line);padding:6px;text-align:left;vertical-align:top}code{font-size:11px}</style>
    <div class="card" style="font-size:12px;color:var(--muted)">Mock started ${esc(STARTED_AT)} · page rendered ${esc(new Date().toISOString())} · <a href="${BASE_PATH}/__mock">↻ refresh</a></div>
    <div class="card"><h3>Fault injection (one-shot, applies to the next matching API call)</h3>
      <form method="post" action="${BASE_PATH}/__mock/faults" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <select name="type"><option value="timeout">timeout (process, but answer after MOCK_TIMEOUT_MS)</option><option value="http503">HTTP 503</option><option value="maintenance">MaintenanceOngoing</option></select>
        <select name="match"><option value="">any API</option><option value="/v2.2/apply/payment">one-time apply</option><option value="/v1/cancel">cancel</option><option value="/v2/reserve">one-time reserve</option><option value="/recurrent/pay/v3/approval">recurrent charge approval</option><option value="/recurrent/pay/v3/reserve">recurrent charge reserve</option></select>
        <button class="primary small" style="width:auto">Add fault</button>
      </form>
      <ul>${faultRows || '<li class="note">none</li>'}</ul>
      ${
        SHOP_URL
          ? `<p class="note">To start over, use <a href="${esc(SHOP_URL)}">🗑 데모 초기화 in the demo shop</a>: it clears the shop's database and this mock together, so they stay in sync.</p>`
          : form('/__mock/reset', {}, '🗑 Reset all mock data')
      }
    </div>
    <div class="card"><h3>Recurrent registrations (자동결제)</h3><table><tr><th>recurrentId</th><th>productCode</th><th>state</th><th>registered</th><th>expired</th><th>demo controls</th></tr>
      ${rows(
        recurrents.map((r) => [
          `<code>${esc(r.recurrentId)}</code>`,
          esc(r.productCode),
          r.recurrentState === 'VALID' ? '<b style="color:var(--green)">VALID</b>' : `<b class="warn">EXPIRED</b> (${esc(r.expireRequester)}: ${esc(r.expireReason)})`,
          esc(r.registYmdt),
          esc(r.expireYmdt),
          r.recurrentState === 'VALID'
            ? form(`/__mock/recurrent/${encodeURIComponent(r.recurrentId)}/user-cancel`, {}, '👤 User cancels in Naver app') +
              form(`/__mock/recurrent/${encodeURIComponent(r.recurrentId)}/decline-next`, {}, `💸 Decline next charge (${r.declineNext} queued)`)
            : '',
        ]),
      )}</table></div>
    <div class="card"><h3>Payments (latest 30)</h3><table><tr><th>paymentId</th><th>kind</th><th>order / merchantPayKey</th><th>amount</th><th>history</th></tr>
      ${rows(
        payments.map((p) => [
          `<code>${esc(p.paymentId)}</code>`,
          esc(p.kind) + (p.choice !== 'pay' ? ` <span class="warn">(${esc(p.choice)})</span>` : ''),
          `<code>${esc(p.merchantPayKey)}</code>`,
          won(p.totalPayAmount),
          p.history.map((h) => `${h.admissionTypeCode} ${h.admissionState} ${won(h.totalPayAmount)}`).join('<br>') || '<span class="note">not approved yet</span>',
        ]),
      )}</table></div>
    <div class="card"><h3>API log (latest first)</h3><table><tr><th>time</th><th>path</th><th>idempotency key</th><th>HTTP</th><th>code</th><th>note</th></tr>
      ${rows(
        store.log.slice(0, 60).map((l: LogEntry) => [
          esc(l.at.slice(11, 19)),
          `<code>${esc(l.path)}</code>`,
          `<code>${esc(l.idempotencyKey ?? '')}</code>`,
          String(l.status),
          l.code === 'Success' ? esc(l.code) : `<b class="warn">${esc(l.code)}</b>`,
          esc(l.note ?? ''),
        ]),
      )}</table></div>
    <p class="note">JSON: <a href="${BASE_PATH}/__mock/state">/__mock/state</a></p>`,
    true,
  );
}
