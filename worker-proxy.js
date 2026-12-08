export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (
      url.pathname.startsWith('/api/') ||
      url.pathname.startsWith('/logos/') ||
      url.pathname.startsWith('/assets/')
    ) {
      const backend = (env.BACKEND_URL || 'https://apparatus-architect-timely-fluid.trycloudflare.com').replace(/\/+$/, '');
      const targetUrl = `${backend}${url.pathname}${url.search}`;
      const headers = new Headers(request.headers);
      headers.delete('host');
      const init = { method: request.method, headers };
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        init.body = request.body;
      }
      try {
        const resp = await fetch(targetUrl, init);
        return new Response(resp.body, {
          status: resp.status,
          statusText: resp.statusText,
          headers: resp.headers,
        });
      } catch (err) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: 'Lokal Reji sunucusuna (tünel) şu an ulaşılamıyor. PC sunucunun açık olduğundan emin olun.',
          }),
          { status: 502, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
        );
      }
    }
    return env.ASSETS.fetch(request);
  },
};
