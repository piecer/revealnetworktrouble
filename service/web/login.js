const form = document.querySelector('#login');
const password = document.querySelector('#password');
const button = form.querySelector('button');
const message = document.querySelector('#message');
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled) return;
  button.disabled = true;
  message.textContent = '';
  try {
    const body = JSON.stringify({ name: document.querySelector('#name').value.trim(), password: password.value });
    password.value = '';
    const response = await fetch('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CheckNetwork': '1' },
      credentials: 'same-origin', redirect: 'error', cache: 'no-store', body, signal: AbortSignal.timeout(15000) });
    if (response.ok) {
      const identity = await response.json();
      if ('BroadcastChannel' in window) new BroadcastChannel('cn-access').postMessage('changed');
      location.replace(identity.mustChange || identity.role === 'viewer' ? '/account' : '/');
      return;
    }
    message.textContent = response.status === 429 ? '로그인 시도가 많습니다. 1분 후 다시 시도하세요.' :
      response.status === 401 ? '계정 ID 또는 비밀번호를 확인하세요.' : '로그인 서비스를 사용할 수 없습니다.';
  } catch { message.textContent = '연결을 확인하고 다시 시도하세요.'; }
  button.disabled = false;
  password.focus();
});
button.disabled = false;
