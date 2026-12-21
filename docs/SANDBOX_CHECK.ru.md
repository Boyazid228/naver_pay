# Проверка на песочнице Naver Pay (тестовые ключи)

Тот же сервис и та же витрина, что и в демо, только вместо мока настоящая песочница Naver:
API `https://dev-pay.paygate.naver.com`, страница оплаты `https://test-m.pay.naver.com`.
Код не меняется, меняются только переменные окружения.

## 0. Без локального запуска: онлайн-демо на Render

Render → сервис → **Environment** → добавь `NAVER_MOCK=false`, `NAVER_CLIENT_ID`,
`NAVER_CLIENT_SECRET`, `NAVER_CHAIN_ID` → **Save, rebuild and deploy**. После деплоя на
витрине значок **REAL Naver Pay**, дальше шаги 3–5. Чтобы вернуть мок, удали `NAVER_MOCK`.

## 1. Ключи (только локально)

```bash
cp .env.real.example .env
```

Заполни в `.env` три значения из developers.pay.naver.com → 샌드박스:
`NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`, `NAVER_CHAIN_ID`.
`.env` в `.gitignore`: не коммить его и не вставляй secret в код, issues или PR.

## 2. Запуск

```bash
docker compose up --build
```

Открой http://localhost:3000 в том же браузере, где будешь платить (Naver вернёт браузер на
`http://localhost:3000/webhooks/naver`, поэтому всё должно идти на одной машине).
Вверху страницы должен быть значок **REAL Naver Pay** (не MOCK).

## 3. Разовый платёж: reserve → оплата → apply

1. **N Pay 로 결제하기** (сумма любая от 100 ₩). Сервис вызывает `v2/reserve`
   и открывает `test-m.pay.naver.com/payments/<reserveId>`.
2. На странице Naver войди своим Naver ID (если попросит) и оплати тестовым способом.
   В песочнице деньги не списываются.
3. Naver вернёт на наш `returnUrl`, сервис вызовет `v2.2/apply/payment` и откроет
   страницу результата. Ожидаем `status=paid`.

## 4. Возвраты и lookup

В таблице платежей у оплаченного заказа:

1. Введи сумму меньше полной (например 100) → **환불**. Ожидаем: статус остаётся `paid`.
2. **네이버 조회** → ответ `v2.3/list/history`: записи `01` (оплата) и `04` (частичная отмена).
3. Поле суммы пустое → **환불**. Ожидаем `refunded`.
4. **네이버 조회** → `01`, `04`, `03`, статус `refunded`.

Проверь и отказ: ещё раз **N Pay 로 결제하기** и на странице Naver нажми отмену/закрыть.
Ожидаем `cancelled`.

## 5. Подписка (자동결제), если ключи её поддерживают

1. **N Pay 정기결제 등록** → страница `test-m.pay.naver.com/payments/recurrent/<reserveId>`
   → зарегистрируй способ оплаты. Ожидаем статус `active` и `recurrentId`.
2. **⏩ 다음 결제일로 이동** → списание (`recurrent/pay/v3/reserve` + `approval`). Ожидаем `paid`.
3. **해지** → `recurrent/expire/v1/request`. Ожидаем `cancelled`.

Если песочница отвечает на регистрацию ошибкой доступа, значит для ключей не включён
자동결제: это ограничение ключей, не нашего кода.

## 6. Что прислать, если что-то не так

Текст ошибки с витрины (правая панель с JSON) и лог сервиса:

```bash
docker compose logs naver-service > naver-sandbox.log
```

В логе нет client secret: сервис его не печатает.
