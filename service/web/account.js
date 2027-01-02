import { startSession } from './session.js';

const get = id => document.getElementById(id);
const roles = { viewer: '조회자', operator: '진단 운영자', admin: '관리자' };
const timestamp = value => new Date(value).toLocaleString('ko-KR');
const errors = {
  400: '계정 ID와 비밀번호 형식, 현재 비밀번호와 다른 값인지 확인하세요.',
  403: '현재 비밀번호 또는 접근 권한을 확인하세요.',
  404: '이미 종료된 세션입니다. 페이지를 새로고침하세요.',
  409: '변경할 수 없습니다. 중복 ID, 최신 계정 상태와 마지막 관리자 여부를 확인하고 관리 정보를 새로고침하세요.',
  429: '요청이 많습니다. 1분 후 다시 시도하세요.'
};
function notice(text, ok = false) {
  const message = get('message');
  if (!message) return;
  message.textContent = text;
  message.dataset.ok = String(ok);
  if (text) message.focus();
}
async function main() {
  const { identity: me, json, leave, mountLogout, signal } = await startSession();
  mountLogout(get('logout'));
  get('identity').textContent = me.name;
  get('role').textContent = roles[me.role];
  get('role').hidden = false;
  get('notice').textContent = me.mustChange ? '첫 로그인 또는 재발급 후에는 임시 비밀번호를 먼저 변경해야 합니다.' :
    me.role === 'viewer' ? '서비스 상태를 조회할 수 있습니다. 진단 실행은 운영자 권한이 필요합니다.' : '진단은 서버에서 승인된 검사와 주소의 조합으로만 실행됩니다.';
  const controls = () => document.querySelectorAll('form:not([hidden]) fieldset, #refresh, #sessions button');
  let pending = false;
  function lock(value) {
    pending = value;
    for (const control of controls()) control.disabled = value || !!control.closest('[hidden]');
  }
  async function act(task) {
    if (pending || signal.aborted) return;
    lock(true);
    notice('');
    try { await task(); }
    catch (error) {
      if (!signal.aborted) notice(errors[error.status] || '처리 결과를 확인할 수 없습니다. 다시 제출하기 전에 현재 상태를 조회하세요.');
    } finally { if (!signal.aborted) lock(false); }
  }
  function bind(id, task) {
    get(id).onsubmit = event => { event.preventDefault(); act(task); };
  }
  bind('change', async () => {
    if (get('next').value !== get('confirm').value) return notice('새 비밀번호 확인이 일치하지 않습니다.');
    const data = { current: get('current').value, password: get('next').value };
    get('change').reset();
    await json('/auth/password', data);
    leave(true);
  });
  get('password-card').hidden = false;
  get('change').querySelector('fieldset').disabled = false;
  if (me.mustChange) return;
  get('console').hidden = me.role === 'viewer';

  async function sessions() {
    const rows = await json('/auth/sessions');
    get('sessions').replaceChildren(...rows.map(row => {
      const item = document.createElement('div');
      item.className = 'row';
      item.append(`${row.id === me.id ? '현재' : '다른'} 세션 · ${timestamp(row.created)} 로그인 / 마지막 요청 ${timestamp(row.last)}`);
      if (row.id !== me.id) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = '세션 종료';
        button.disabled = pending;
        button.onclick = () => act(async () => { await json('/auth/revoke', { id: row.id }); await sessions(); });
        item.append(button);
      }
      return item;
    }));
  }
  const grants = Object.entries(roles);
  let users = new Map();
  function select() {
    const user = users.get(get('subject').value);
    get('replacement').value = '';
    get('edit-role').value = user.role;
    get('active').value = String(user.active);
  }
  async function refresh(preferred = get('subject').value) {
    const [directory, history] = await Promise.all([json('/auth/users'), json('/auth/audit')]);
    signal.throwIfAborted();
    users = new Map(directory.map(u => [u.name, u]));
    get('subject').replaceChildren(...directory.map(u => new Option(`${u.name} · ${roles[u.role]}${!u.active ? ' · 중지' : u.mustChange ? ' · 변경 대기' : ''}`, u.name)));
    if (users.has(preferred)) get('subject').value = preferred;
    select();
    get('audit').replaceChildren(...history.map(event => {
      const row = document.createElement('tr');
      for (const text of [timestamp(event.at), event.actor, roles[event.role], event.action, event.account, event.status, event.id]) {
        const cell = document.createElement('td'); cell.textContent = text || '—'; row.append(cell);
      }
      return row;
    }));
    get('admin').hidden = false;
  }
  async function change(action, data) {
    const { name, version, role, active } = users.get(get('subject').value);
    if (action === 'update' && role === data.role && active === data.active) {
      return notice('변경된 권한이 없습니다. 세션만 종료하려면 모든 세션 회수를 선택하세요.', true);
    }
    if (!window.confirm(`${name} 계정의 모든 세션이 종료됩니다. 계속할까요?`)) return;
    get('replacement').value = '';
    await json('/auth/' + action, { name, version, ...data });
    if (name === me.name) return leave(true);
    await refresh(name);
    notice(`${name} 계정에 반영했습니다.`, true);
  }
  if (me.role === 'admin') {
    for (const id of ['new-role', 'edit-role']) get(id).replaceChildren(...grants.map(([key, label]) => new Option(label, key)));
    get('subject').onchange = select;
    bind('create', async () => {
      const name = get('new-name').value.trim();
      const data = { name, role: get('new-role').value, password: get('temporary').value };
      get('temporary').value = '';
      await json('/auth/create', data);
      get('create').reset();
      await refresh(name);
      notice(`${name} 계정을 발급했습니다.`, true);
    });
    bind('edit', () => change('update', { role: get('edit-role').value, active: get('active').value === 'true' }));
    bind('reset', () => change('reset', { password: get('replacement').value }));
    get('revoke').onclick = () => act(() => change('revoke-all', {}));
    get('refresh').onclick = () => act(() => refresh());
  }
  await act(async () => {
    await sessions();
    get('self').hidden = false;
    if (me.role === 'admin') await refresh();
    const [health, checks] = await Promise.all([json('/api/v1/health'), json('/api/v1/checks')]);
    signal.throwIfAborted();
    if (health.status !== 'ok' || !Array.isArray(checks.kinds)) throw new Error('invalid service status');
    get('health').textContent = 'API 응답 정상 · 진단 대상의 상태와는 별개입니다.';
    get('supported').textContent = checks.kinds.join(' · ');
    if (me.role !== 'viewer') {
      const targets = await json('/auth/targets');
      get('targets').replaceChildren(...targets.map(target => {
        const item = document.createElement('li'); item.textContent = `${target.kind} · ${target.address}`; return item;
      }));
      if (!targets.length) get('targets').textContent = '승인된 대상이 없어 진단을 실행할 수 없습니다.';
      get('catalog').hidden = false;
    }
  });
}
main().catch(() => notice('계정 정보를 열 수 없습니다. 새로고침해 주세요.'));
