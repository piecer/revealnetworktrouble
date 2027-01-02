// Served as /session.js on the dedicated loopback listener only. Never read
// account state, forward credentials, or fall back to a different API origin.
export function startSession(dispose) {
  const owner = new AbortController();
  window.addEventListener('pagehide', () => {
    owner.abort();
    dispose();
  }, { once: true });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

  async function request(path, opts = {}) {
    owner.signal.throwIfAborted();
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || url.username || url.password ||
        !(url.pathname.startsWith('/api/v1/') || url.pathname === '/auth/targets')) throw new Error('origin');
    const headers = { 'X-CheckNetwork': '1' };
    if (opts.method === 'POST') headers['Content-Type'] = 'application/json';
    return fetch(url, {
      method: opts.method ?? 'GET', body: opts.body, headers, credentials: 'omit',
      redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([owner.signal, opts.signal ?? AbortSignal.timeout(15000)])
    });
  }
  async function json(path) {
    const response = await request(path);
    if (!response.ok) throw new Error('catalog');
    return response.json();
  }
  return { local: true, identity: { role: 'operator' }, signal: owner.signal, request, json };
}
