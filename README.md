# Uzum ERP

## MCP server (AI agentlar uchun)

Manzil: `https://uzum-erp.onrender.com/mcp` (Streamable HTTP). Kalit: `Authorization: Bearer <MCP_API_KEY>`.

```bash
claude mcp add --transport http uzum-erp https://uzum-erp.onrender.com/mcp \
  --header "Authorization: Bearer <MCP_API_KEY>"
```

Sarlavha qo'sha olmaydigan mijozlar uchun `MCP_ALLOW_URL_KEY=true` qo'yib, `/mcp/<MCP_API_KEY>` manzilini ishlating. Bunda kalit havolaning ichida bo'ladi, uni hech kimga bermang.

| Bo'lim | Vositalar |
| --- | --- |
| Nakladnoy (FBO) | `list_invoices`, `get_invoice`, `search_skus_for_invoice`, `create_invoice`, `replace_invoice_items`, `list_time_slots`, `set_time_slot`, `set_invoice_ettn`, `cancel_invoice`, `get_invoice_documents`, `print_sku_qr_codes` |
| Mahsulot | `list_products`, `get_product`, `get_category_requirements`, `get_attribute_options`, `create_product`, `edit_product`, `resubmit_blocked_product`, `set_product_attributes`, `edit_skus`, `update_prices`, `archive_product` |
| Marketing | `list_sales`, `get_sale_products`, `add_products_to_sale`, `edit_sale_prices`, `remove_product_from_sale`, `list_promotions`, `set_promotion` |
| Analitika va sharhlar | `list_shops`, `get_sales_analytics`, `get_finance_overview`, `list_orders`, `list_expenses`, `list_reviews`, `reply_to_review` |

QR soni har donaga: FOOTZY - 2, ParfumePoint - 1.

## Avtomatik bron

Bot har 30 soniyada tekshiradi: "Yaratilgan" holatidagi, vaqti tanlanmagan yangi nakladnoyga eng yaqin bo'sh vaqtni o'zi bron qiladi, keyin guruhga nakladnoy PDF'i va QR-kodlarni yuboradi.

## Muhit o'zgaruvchilari

| Nomi | Standart | Vazifasi |
| --- | --- | --- |
| `MCP_API_KEY` | - | MCP kaliti. Berilmasa MCP yopiq (503) |
| `UZUM_TRANSPORT` | `direct` | Kabinet so'rovlari yo'li: `direct` - to'g'ridan-to'g'ri, `browser` - [Browser Worker](browser-worker/README.md) orqali. OpenAPI'ga ta'sir qilmaydi |
| `UZUM_BROWSER_WORKER_URL` | - | Worker manzili (`browser` uchun majburiy) |
| `UZUM_BROWSER_WORKER_SECRET` | - | Worker'dagi `WORKER_SECRET` bilan bir xil (`browser` uchun majburiy) |
| `UZUM_BROWSER_TIMEOUT` | `30000` | Worker so'rovining chegarasi, ms |
| `UZUM_OPENAPI_KEY` (yoki `UZUM_API_KEYS`) | - | Rasmiy Uzum API kaliti. Bor bo'lsa mahsulotlar, narx, nakladnoy ro'yxati, savdo, xarajat va yorliqlar shu API orqali ishlaydi |
| `KEEP_ALIVE` | `true` | Render serverini uxlatmaslik uchun har 10 daqiqada o'ziga so'rov. `false` - o'chiradi |
| `MCP_ALLOW_URL_KEY` | `false` | Kalitni URL ichida qabul qilish |
| `UZUM_IMAGES_UPLOAD_KEY` | - | Yangi rasm yuklash uchun (Uzum rasm yuklash so'rovidagi `Authorization` qiymati). Berilmasa faqat images.uzum.uz rasmlari ishlaydi |
| `PUBLIC_BASE_URL` | `RENDER_EXTERNAL_URL` | PDF havolalari uchun server manzili |
| `AUTO_BOOK_SLOTS` | `true` | `false` - avtomatik bronni o'chiradi |
| `AUTO_BOOK_MIN_LEAD_HOURS` | `2` | Vaqt hozirdan kamida necha soat keyin bo'lsin |
| `AUTO_BOOK_MAX_DAYS` | `30` | Eng uzog'i necha kun ichida |
| `AUTO_BOOK_MAX_INVOICE_AGE_DAYS` | `7` | Bundan eski nakladnoylarga tegilmaydi |
| `QR_LABEL_TYPE_ID` | `5` | 5: 43x25 termo, 1: 30x20 termo, 2: 38x21.2, 3: 48.5x25.4, 4: 70x37 |

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
