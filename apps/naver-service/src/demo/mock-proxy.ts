import { request } from 'node:http';
import type { NextFunction, Request, Response } from 'express';

/** Public path the mock Naver Pay is served under when it shares the service's host. */
export const MOCK_PATH = '/naver-mock';

/**
 * Forwards `/naver-mock/*` to the mock Naver Pay running next to the service
 * (`NAVER_MOCK_PROXY_URL`, e.g. http://127.0.0.1:4010). Used for online demos
 * where only one public URL is available (Render free tier): the buyer's
 * browser opens the mock payment page through the service's own host.
 * Must be registered before the body parsers, so the raw body is forwarded.
 */
export function mockProxy(target: string) {
  const upstream = new URL(target);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.url !== MOCK_PATH && !req.url.startsWith(`${MOCK_PATH}/`)) return next();
    const proxied = request(
      {
        hostname: upstream.hostname,
        port: upstream.port,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: upstream.host },
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    proxied.on('error', (err) => {
      if (!res.headersSent) res.status(502).json({ code: 'MockUnavailable', message: String(err) });
    });
    req.pipe(proxied);
  };
}
