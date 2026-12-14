import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { PaymentErrorFilter } from './common/payment-error.filter.js';
import { mockProxy } from './demo/mock-proxy.js';

// Body parsers are added below, after the optional mock proxy, which needs the raw request body.
const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
const mockProxyUrl = process.env.NAVER_MOCK_PROXY_URL;
if (mockProxyUrl) app.use(mockProxy(mockProxyUrl));
app.useBodyParser('json');
app.useBodyParser('urlencoded', { extended: true });
app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
app.useGlobalFilters(new PaymentErrorFilter());
app.enableShutdownHooks();
// Demo shop page: GET / (public/index.html) and /result.html.
if (process.env.DEMO_MODE !== 'false') app.useStaticAssets(fileURLToPath(new URL('../public', import.meta.url)));
const port = Number(process.env.PORT ?? 3000);
await app.listen(port);
Logger.log(
  `Naver Pay service on http://localhost:${port} — Naver API: ${process.env.NAVER_API_BASE_URL || (process.env.NAVER_MOCK === 'true' ? 'mock' : 'Naver')}` +
    (mockProxyUrl ? ` — mock pages under /naver-mock` : ''),
  'Bootstrap',
);
