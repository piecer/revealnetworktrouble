// Bind every request (including reads) to the identity which mounted this page.
// A sibling tab can replace our HttpOnly cookie without changing this document.
export async function startSession(dispose = () => {}) {
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('cn-access') : null;
  const owner = new AbortController();
  let timer, polling, identity, pending, deadline;
  function retire() {
    if (owner.signal.aborted) return;
    document.documentElement.hidden = true;
    owner.abort();
    clearTimeout(timer);
    clearInterval(polling);
    channel?.close();
    try { dispose(); } finally { document.body.replaceChildren(); }
  }
  function leave(announce = false) {
    if (owner.signal.aborted) return;
    if (announce) channel?.postMessage('changed');
    try { retire(); } finally { location.replace('/login'); }
  }
  if (channel) channel.onmessage = () => leave();
  window.addEventListener('pagehide', retire, { once: true });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

  async function readIdentity(retry = true) {
    const before = performance.now();
    const response = await fetch('/auth/me', {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: identity ? { 'X-CSRF-Token': identity.csrf } : {},
      signal: AbortSignal.any([owner.signal, AbortSignal.timeout(8000)])
    });
    if (!response.ok) throw new Error('session');
    const current = await response.json();
    owner.signal.throwIfAborted();
    if (!current.id || !current.csrf || (identity && current.id !== identity.id)) throw new Error('changed');
    if (!Number.isFinite(current.remaining)) throw new Error('invalid lifetime');
    deadline = before + current.remaining;
    if (performance.now() >= deadline) {
      // A read started just before a renewal may arrive after the old budget.
      if (retry) return readIdentity(false);
      throw new Error('expired');
    }
    identity = current;
    clearTimeout(timer);
    timer = setTimeout(revalidate, Math.ceil(deadline - performance.now()));
  }
  function check() {
    if (!pending) pending = readIdentity().catch(() => leave()).finally(() => { pending = null; });
    return pending;
  }
  // The local deadline is an estimate. A user action in this or another tab
  // may have renewed the server session since our last passive check.
  async function revalidate() {
    if (owner.signal.aborted) return;
    const root = document.documentElement;
    root.inert = true;
    root.style.visibility = 'hidden';
    await check();
    if (owner.signal.aborted) return;
    root.style.visibility = '';
    root.inert = false;
  }
  await check();
  owner.signal.throwIfAborted();
  polling = setInterval(() => { if (!document.hidden) check(); }, 15000);
  window.addEventListener('focus', check, { signal: owner.signal });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); }, { signal: owner.signal });

  async function request(path, opts = {}) {
    owner.signal.throwIfAborted();
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || url.username || url.password || !/^\/(auth|api\/v1)\//.test(url.pathname)) throw new Error('origin');
    if (performance.now() >= deadline) {
      await revalidate();
      owner.signal.throwIfAborted();
    }
    const headers = { 'X-CheckNetwork': '1', 'X-CSRF-Token': identity.csrf };
    if (opts.method === 'POST') headers['Content-Type'] = 'application/json';
    const response = await fetch(url, { method: opts.method ?? 'GET', body: opts.body, headers,
      credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([owner.signal, opts.signal ?? AbortSignal.timeout(15000)]) });
    if (response.status === 401) leave();
    if (response.status === 403) await check();
    owner.signal.throwIfAborted();
    return response;
  }
  async function json(path, data) {
    const response = await request(path, data ? { method: 'POST', body: JSON.stringify(data) } : {});
    if (!response.ok) throw Object.assign(new Error('request'), { status: response.status });
    const result = await response.json();
    owner.signal.throwIfAborted();
    return result;
  }
  function mountLogout(button) {
    button.onclick = async () => {
      button.disabled = true;
      try {
        await json('/auth/logout', {});
        leave(true);
      } catch {
        if (!owner.signal.aborted) {
          button.textContent = '로그아웃 재시도';
          button.disabled = false;
          check();
        }
      }
    };
    button.disabled = false;
  }
  return { identity, request, json, leave, mountLogout, signal: owner.signal };
}
