# uzum-browser-worker

ERP va Uzum seller kabineti o'rtasidagi alohida xizmat. ERP oddiy HTTP so'rov yuboradi, worker uni haqiqiy Chromium ichida, `seller.uzum.uz` sahifasidan bajaradi va javobni qaytaradi.

> **Cloudflare haqida.** Worker Cloudflare tekshiruvini chetlab o'tmaydi: o'zini boshqa brauzer qilib ko'rsatmaydi va tekshiruvni yechmaydi. Uzum bu serverni to'xtatsa, javob `status: 403, challenge: true` bo'ladi. 2026-yil 24-dekabrdagi tekshiruvda Render (Oregon) dan ochilgan Chromium'ga `seller.uzum.uz` sahifasining o'zi ham shu tekshiruvni qaytardi. Bunday holatda yagona to'g'ri yo'l - Uzumdan server IP'siga ruxsat olish yoki rasmiy OpenAPI'dan foydalanish.

## So'rov yo'li

1. ERP xizmati `uzumFetch(url, init)` ni chaqiradi (`src/modules/uzum-api/uzum-transport.ts`). U `fetch()` kabi `Response` qaytaradi.
2. `UZUM_TRANSPORT=browser` bo'lsa, so'rov `POST /internal/request` ga `Authorization: Bearer <secret>` bilan boradi. `direct` bo'lsa, avvalgidek to'g'ridan-to'g'ri Uzumga ketadi.
3. Worker kalitni, manzilni (`src/allowlist.ts`), metodni, headerlarni va hajmni tekshiradi.
4. Hisobning alohida brauzer konteksti topiladi yoki ochiladi. Sahifa ichida `fetch()` bajariladi: `Origin`, `Referer`, `User-Agent` ni Chromium o'zi qo'yadi, `Authorization` va `x-iid` ERP'dan keladi, cookie sessiyasi kontekstga yoziladi.
5. Uzum javobining holati, headerlari va matni aynan qaytadi, ERP undan `Response` yasaydi. `UzumClient` va boshqa xizmatlar farqni sezmaydi.

Login ERP'da qoladi: `loginToUzum()` shu yo'l orqali token oladi va bazaga yozadi. Worker token saqlamaydi. 401 kelganda worker sessiyani yopadi, ERP qayta login qiladi va yangi token yangi sessiya ochadi.

Rasmiy OpenAPI (`/api/seller-openapi`) hech qachon workerdan o'tmaydi.

## API

| Manzil | Kalit | Vazifasi |
| --- | --- | --- |
| `GET /health` | yo'q | Jarayon tirik |
| `GET /ready` | yo'q | Chromium tayyor bo'lsa 200, aks holda 503 |
| `GET /internal/status` | bor | Xotira, sessiyalar, qulashlar soni, oxirgi Uzum javobi |
| `POST /internal/request` | bor | Uzumga so'rov |

```json
{
  "accountId": "a1b2c3",
  "method": "GET",
  "url": "https://api.uzum.uz/api/seller/shop/",
  "headers": { "Authorization": "Bearer ..." },
  "body": null,
  "timeoutMs": 30000
}
```

Uzum javob bergan bo'lsa (xato bo'lsa ham) worker HTTP 200 va quyidagini qaytaradi. `body` JSON'ga aylantirilmaydi, shunda katta raqamlar va PDF buzilmaydi:

```json
{
  "success": true,
  "requestId": "...",
  "status": 200,
  "headers": { "content-type": "application/json" },
  "bodyEncoding": "utf8",
  "body": "[...]",
  "challenge": false,
  "sessionExpired": false
}
```

Worker xatosi 4xx/5xx va `{ "success": false, "error": { "code", "message", "outcome" } }` bo'ladi. `outcome: "not_sent"` - so'rov Uzumga ketmagan. `"unknown"` - ketgan bo'lishi mumkin. Avtomatik qayta urinish faqat `GET` yoki `not_sent` uchun.

## Muhit o'zgaruvchilari

| Nomi | Standart | Vazifasi |
| --- | --- | --- |
| `WORKER_SECRET` | majburiy | ERP bilan umumiy kalit, kamida 32 belgi (`openssl rand -hex 32`) |
| `PORT` | `10000` | |
| `MAX_CONCURRENCY` | `2` | Bir vaqtdagi so'rovlar |
| `MAX_QUEUE` | `50` | Navbat uzunligi, oshsa 503 |
| `MAX_SESSIONS` | `5` | Ochiq hisob kontekstlari |
| `SESSION_IDLE_MINUTES` | `15` | Shuncha ishlatilmagan sessiya yopiladi |
| `MAX_RETRIES` | `1` | Xavfsiz qayta urinishlar |
| `RATE_LIMIT_PER_MINUTE` | `300` | |
| `BROWSER_MAX_REQUESTS` | `1000` | Shundan keyin Chromium qayta ochiladi (xotira uchun) |
| `STARTUP_PROBE` | `true` | Ishga tushganda Uzumga bitta hisobsiz `GET` yuborib, natijasini logga yozadi |
| `LOG_LEVEL` | `info` | |
| `CHROMIUM_EXECUTABLE_PATH` | - | Boshqa Chromium ishlatish uchun |

ERP tomonida: `UZUM_TRANSPORT` (`direct` yoki `browser`), `UZUM_BROWSER_WORKER_URL`, `UZUM_BROWSER_WORKER_SECRET`, `UZUM_BROWSER_TIMEOUT`.

## Mahalliy ishga tushirish

```bash
npm ci
npx playwright install chromium
WORKER_SECRET=$(openssl rand -hex 32) npm run dev
```

Testlar soxta Uzum serveri bilan ishlaydi, haqiqiy Uzumga so'rov ketmaydi (`openssl` kerak): `npm test`, `npm run lint`, `npm run typecheck`.

## Render'ga joylash

1. `browser-worker/render.yaml` ni Blueprint sifatida qo'shing (Private Service, 2 GB).
2. ERP xizmatiga `UZUM_BROWSER_WORKER_URL=http://<ichki manzil>:10000` va `UZUM_BROWSER_WORKER_SECRET` ni yozing.
3. Worker logida `probe.result` ni ko'ring. `reachable: true` bo'lsagina ERP'da `UZUM_TRANSPORT=browser` qiling.
4. Ortga qaytish: `UZUM_TRANSPORT=direct`.

**Bepul tarif doimiy ishlash uchun yaramaydi.** Bitta workspace'ga oyiga 750 soat beriladi, ERP `KEEP_ALIVE` bilan buning deyarli hammasini oladi. Ikkinchi doimiy xizmat limitni tugatadi va Render hamma bepul xizmatlarni, ERP'ni ham, oy oxirigacha to'xtatadi. Bundan tashqari bepul xizmat ichki tarmoqdan so'rov qabul qilmaydi va 15 daqiqada uxlaydi.

Cron Job kerak emas: eskirgan sessiyalarni tozalash, Chromium'ni tiklash va xotira hisoboti har daqiqada worker'ning ichida bajariladi. Tashqi monitoring kerak bo'lsa, ommaviy manzilli xizmatda `/ready` ni 5 daqiqada bir tekshirish yetarli.

## Muammolar

| Belgi | Sababi va yechimi |
| --- | --- |
| `challenge: true`, `probe.result reachable: false` | Cloudflare server IP'sini to'xtatyapti. Uzumdan ruxsat so'rang, `UZUM_TRANSPORT=direct` qoldiring |
| `ORIGIN_UNAVAILABLE` | `seller.uzum.uz` ochilmadi (Cloudflare'dan boshqa sabab). Logdagi `origin.refused` holatiga qarang |
| `UNAUTHORIZED` | `WORKER_SECRET` va `UZUM_BROWSER_WORKER_SECRET` har xil |
| `TARGET_NOT_ALLOWED` | Yangi endpoint `src/allowlist.ts` ga qo'shilmagan |
| Ko'p `401` | ERP'da `AUTO_LOGIN`, `UZUM_USERNAME`, `UZUM_PASSWORD` ni tekshiring |
| `browser.crashed` takrorlansa | Xotira yetmayapti: `worker.stats` dagi `memoryMb` ga qarang, tarifni oshiring yoki `MAX_CONCURRENCY=1` qiling |
| `UPSTREAM_TIMEOUT` yozuvchi amalda | Amal bajarilgan bo'lishi mumkin, avval kabinetdan tekshiring |
