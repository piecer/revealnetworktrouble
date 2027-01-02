"""Exercise both service listeners in a disposable local-only workspace."""
import hashlib
import http.client
import json
import os
import pty
import secrets
import select
import socket
import ssl
import subprocess
import sys
import tempfile
from pathlib import Path


def initialize(binary, root, password):
    master, slave = pty.openpty()
    try:
        with subprocess.Popen([binary, 'init', '-admin', 'owner', '-data', root],
                              stdin=slave, stderr=subprocess.PIPE) as child:
            try:
                assert child.stderr is not None
                for marker in (b'Passphrase (15+ characters): ', b'Confirm: '):
                    received = b''
                    while marker not in received:
                        if not select.select([child.stderr], [], [], 10)[0]:
                            raise TimeoutError('no CLI prompt')
                        chunk = os.read(child.stderr.fileno(), 1024)
                        if not chunk:
                            raise RuntimeError('unexpected end of CLI prompt')
                        received += chunk
                    os.write(master, password + b'\n')
                if child.wait(timeout=15) != 0:
                    raise RuntimeError('initialization failed')
            finally:
                if child.poll() is None:
                    child.kill()
    finally:
        os.close(master)
        os.close(slave)


def check_automation(addr, cert, token):
    # Use a real TLS client and the test certificate as its only trust anchor.
    context = ssl.create_default_context(cafile=str(cert))
    conn = http.client.HTTPSConnection(addr, context=context, timeout=5)
    try:
        for path, credential, expected, media in [
            ('/api/v1/health', None, 401, None),
            ('/api/v1/health', secrets.token_hex(32), 401, None),
            ('/auth/users', token, 403, None),
            ('/api/v1/health', token, 200, None),
            ('/api/v1/checks', token, 200, None),
            ('/api/v1/reports', token, 200, 'application/json'),
            ('/api/v1/reports?geo_details=1', token, 200, 'application/json; charset=utf-8'),
        ]:
            headers = {'Authorization': 'Bearer ' + credential} if credential else {}
            if media:
                headers['Content-Type'] = media
                body = json.dumps({'targets': [{'kind': 'dns', 'address': '8.8.8.8'}]})
                conn.request('POST', path, body, headers)
            else:
                conn.request('GET', path, headers=headers)
            response = conn.getresponse()
            data = response.read()
            if response.status != expected or response.getheader('Set-Cookie') or token.encode() in data:
                raise RuntimeError(f'wrong machine response on {path}: {response.status}')
            if media and json.loads(data)['results'][0]['address'] != '8.8.8.8':
                raise RuntimeError('missing machine result')
    finally:
        conn.close()


def exercise(binary, root):
    password = secrets.token_hex(20).encode('ascii')
    initialize(binary, root, password)
    key, cert, targets = [root / name for name in ('tls.key', 'cert.pem', 'approved.json')]
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1',
                    '-keyout', key, '-out', cert], check=True, stderr=subprocess.DEVNULL, timeout=20)
    key.chmod(0o600)
    # A numeric literal resolves in-process, without DNS or a remote probe.
    targets.write_text('[{"kind":"dns","address":"8.8.8.8"}]', encoding='utf-8')
    targets.chmod(0o600)
    token = secrets.token_hex(32)
    verifier = root / 'api.sha256'
    verifier.write_text(hashlib.sha256(token.encode()).hexdigest() + '\n', encoding='ascii')
    verifier.chmod(0o600)
    with socket.socket() as reserve, socket.socket() as second:
        reserve.bind(('127.0.0.1', 0))
        second.bind(('127.0.0.1', 0))
        addr = '127.0.0.1:' + str(reserve.getsockname()[1])
        local = '127.0.0.1:' + str(second.getsockname()[1])
    origin = 'https://' + addr
    with subprocess.Popen([binary, 'serve', '-listen', addr, '-origin', origin, '-cert', cert,
                           '-local-listen', local, '-bearer-sha256-file', verifier,
                           '-key', key, '-targets', targets, '-data', root], stdout=subprocess.PIPE) as server:
        try:
            assert server.stdout is not None
            if not select.select([server.stdout], [], [], 12)[0] or addr.encode() not in server.stdout.readline():
                raise RuntimeError('service startup failed')
            check_automation(addr, cert, token)
            subprocess.run(['node', Path(__file__).with_name('browser.cjs'), origin, 'http://' + local],
                           input=password, check=True, timeout=100)
        finally:
            if server.poll() is None:
                server.terminate()
            try:
                server.wait(timeout=60)
            except subprocess.TimeoutExpired:
                server.kill()
                raise
        if server.returncode != 0:
            raise RuntimeError('service shutdown failed')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='cn-access-') as work:
        exercise(Path(sys.argv[1]).resolve(), Path(work).resolve())
