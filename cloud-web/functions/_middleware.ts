interface MiddlewareEnv {
  ASSETS: Fetcher;
}

const SPA_PREFIXES = ['/cloud', '/admin', '/s/'];

export const onRequest: PagesFunction<MiddlewareEnv> = async (context) => {
  const url = new URL(context.request.url);
  const pathname = url.pathname;

  if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) {
    return context.next();
  }

  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  if (
    normalizedPath === '/app' ||
    normalizedPath === '/app.html' ||
    normalizedPath.startsWith('/app/')
  ) {
    return new Response('Not Found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  const isSpaRoute =
    pathname === '/s' ||
    SPA_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));

  if (isSpaRoute) {
    const spaUrl = new URL('/cloud', url.origin);
    return context.env.ASSETS.fetch(new Request(spaUrl.toString(), context.request));
  }

  return context.next();
};
