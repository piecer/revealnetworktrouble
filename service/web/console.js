import { startSession } from './session.js';

const en = location.search === '?lang=en';
const text = (ko, english) => en ? english : ko;
const memory = new Map();
let app;
async function main() {
  const session = await startSession(() => { app?.destroy(); memory.clear(); });
  if (session.identity.mustChange || session.identity.role === 'viewer') { location.replace('/account'); return; }
  const startup = document.querySelector('#console-startup');
  const workspace = document.querySelector('#console-workspace');
  const header = document.querySelector('.product-header');
  const bar = document.createElement('div'); bar.id = 'access-bar';
  if (session.local) {
    const badge = document.createElement('span'); badge.id = 'local-mode';
    badge.textContent = text('로컬 · 로그인 없음', 'Local · No sign-in');
    bar.append(badge);
  } else {
    const link = document.createElement('a'); link.id = 'account-link'; link.href = '/account'; link.textContent = text('내 계정', 'Account');
    const exit = document.createElement('button'); exit.id = 'logout'; exit.type = 'button'; exit.textContent = text('로그아웃', 'Sign out');
    session.mountLogout(exit);
    bar.append(link, exit);
  }
  header.append(bar);
  const policy = document.createElement('details'); policy.id = 'policy';
  const caption = document.createElement('summary');
  policy.append(caption); header.after(policy);
  try {
    const [{ bootstrap }, approvedTargets] = await Promise.all([import('/app.js'), session.json('/auth/targets')]);
    session.signal.throwIfAborted();
    const workspaceStorage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
    const fetchImpl = async (path, opts) => {
      const response = await session.request(path, opts);
      if (new URL(path, location.origin).pathname === '/api/v1/reports' && [403, 429, 503].includes(response.status)) {
        const status = response.status;
        const message = status === 403 ? text('승인된 검사 종류와 주소가 정확히 일치해야 합니다.', 'Use an approved check type and exact address.') :
          status === 429 ? text('진행 중인 검사 또는 사용량 제한이 있습니다. 1분 후 다시 시도하세요.', 'Busy or rate-limited. Retry in a minute.') :
            text('현재 진단 서비스를 사용할 수 없습니다.', 'The service is unavailable.');
        await response.body?.cancel();
        throw { kind: 'http', code: 'service_refusal', status, message, retryable: status !== 403 };
      }
      return response;
    };
    app = bootstrap({ document, window, fetchImpl, workspaceStorage, approvedTargets });
    const connection = document.querySelector('#connection-settings');
    connection.replaceChildren(...connection.querySelectorAll('input, #credential-status'));
    const count = approvedTargets.length;
    const label = count ? text(`승인 검사 ${count}개 · 서버에서 실행`, `${count} approved checks · run on server`) : text('승인 대상 없음 · 진단 불가', 'No approved targets · diagnostics unavailable');
    caption.textContent = session.local ? label : `${session.identity.name} · ${label}`;
    const list = document.createElement('pre');
    list.textContent = [text('검사와 주소가 모두 일치해야 합니다. 한 번에 최대 5개 · 분당 12회 요청', 'Match both type and address. Up to 5 per batch, 12 requests per minute.'), ...approvedTargets.map(t => `${t.kind}   ${t.address}`)].join('\n');
    policy.append(list);
  } catch {
    if (session.signal.aborted) return;
    startup.prepend(bar);
    startup.querySelector('[role="status"]').textContent = text('콘솔을 열 수 없습니다.', 'Console unavailable.');
    return;
  }
  startup.remove();
  workspace.inert = false;
  workspace.hidden = false;
}
main().catch(() => location.replace('/login'));
