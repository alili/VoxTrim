import { describe, expect, it, vi } from 'vitest';
import { onRequest } from '../../cloud-web/functions/_middleware';

function createMockContext(urlStr: string) {
  const next = vi.fn(async () => new Response('next-ok', { status: 200 }));
  const fetchAsset = vi.fn(async (req: Request) => new Response(`asset:${new URL(req.url).pathname}`, { status: 200 }));
  const context = {
    request: new Request(urlStr),
    env: {
      ASSETS: {
        fetch: fetchAsset,
      },
    },
    next,
  } as unknown as Parameters<typeof onRequest>[0];
  return { context, next, fetchAsset };
}

describe('cloud-web _middleware', () => {
  it('returns 404 for /app, /app/, /app.html, and /app/* routes', async () => {
    for (const path of ['/app', '/app/', '/app.html', '/app/test']) {
      const { context, next, fetchAsset } = createMockContext(`https://voxtrim.pages.dev${path}`);
      const res = await onRequest(context);
      expect(res.status).toBe(404);
      expect(next).not.toHaveBeenCalled();
      expect(fetchAsset).not.toHaveBeenCalled();
    }
  });

  it('serves /cloud internally for /cloud, /admin, and /s/* routes', async () => {
    for (const path of ['/cloud', '/admin', '/s/demo123']) {
      const { context, next, fetchAsset } = createMockContext(`https://voxtrim.pages.dev${path}`);
      const res = await onRequest(context);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('asset:/cloud');
      expect(fetchAsset).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('passes through root and /api/health to next()', async () => {
    for (const path of ['/', '/api/health']) {
      const { context, next, fetchAsset } = createMockContext(`https://voxtrim.pages.dev${path}`);
      const res = await onRequest(context);
      expect(res.status).toBe(200);
      expect(next).toHaveBeenCalledTimes(1);
      expect(fetchAsset).not.toHaveBeenCalled();
    }
  });
});
