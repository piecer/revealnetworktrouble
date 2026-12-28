"""Exercise the archive shell gates with no Docker daemon or actual builds."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


DOCKER = r'''#!/bin/sh
set -eu
if [ "$1" = info ]; then exit 0; fi
case "$1 $2" in
    'image ls') case "$*" in *--quiet*) name=images ;; *) name=tags ;; esac ;;
    'container ls') name=containers ;;
    'network ls') name=networks ;;
    'buildx build')
        touch "$TMPDIR/built"
        for arg do
            case "$arg" in --output=type=docker,dest=*) file=${arg#*dest=}; touch "${file%%,*}"; exit 0 ;; esac
        done
        exit 90 ;;
    *) exit 91 ;;
esac
phase=before
if [ -e "$TMPDIR/built" ]; then phase=after; fi
printf '%s\n' "$phase:$name" >> "$TMPDIR/observed"
if [ "$phase:$name" = "$FAIL_AT" ]; then exit 42; fi
'''

VALIDATOR = '''import json, sys
from pathlib import Path
if '--extract-dir' in sys.argv:
    out = Path(sys.argv[sys.argv.index('--extract-dir') + 1])
    for name in ('checknetwork-api', 'traceroute'):
        (out / name).touch()
print(json.dumps(dict.fromkeys('schema config manifest rootfs layers binary traceroute go_version go_path'.split(), 'fixture')))
'''


class ArchiveInventoryTests(unittest.TestCase):
    def run_gate(self, kind, fault):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            scripts = root / 'scripts'
            scripts.mkdir()
            name = f'verify_{kind}_archive_real_test.sh'
            shutil.copyfile(Path(__file__).with_name(name), scripts / name)
            (scripts / f'verify_{kind}_archive.py').write_text(VALIDATOR)
            docker = root / 'docker'
            docker.write_text(DOCKER)
            docker.chmod(0o700)
            if fault == 'sha256sum':
                checksum = root / 'sha256sum'
                checksum.write_text('#!/bin/sh\nprintf "sha256sum\\n" >> "$TMPDIR/observed"\nexit 42\n')
                checksum.chmod(0o700)
            env = dict(PATH=f'{root}:{os.environ["PATH"]}', TMPDIR=directory, FAIL_AT=fault)
            result = subprocess.run(['sh', str(scripts / name), '0.1.0', 'a' * 40, '1'],
                                    env=env, cwd=root, capture_output=True, timeout=10)
            return result, (root / 'observed').read_text().splitlines(), (root / 'built').exists()

    def test_failed_listing_is_not_an_empty_inventory(self):
        for kind in ('api', 'web'):
            names = ['images', 'tags']
            if kind == 'web':
                names.extend(['containers', 'networks'])
            listings = [f'{phase}:{name}' for phase in ('before', 'after') for name in names]
            result, observed, built = self.run_gate(kind, '')
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(built)
            self.assertCountEqual(observed, listings)
            for fault in listings:
                with self.subTest(kind=kind, fault=fault):
                    result, observed, built = self.run_gate(kind, fault)
                    self.assertIn(fault, observed)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(result.stdout, b'')
                    self.assertEqual(built, fault.startswith('after:'))

    def test_failed_web_checksum_does_not_publish_success(self):
        result, observed, _ = self.run_gate('web', 'sha256sum')
        self.assertIn('sha256sum', observed)
        self.assertIn('after:networks', observed)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')


if __name__ == '__main__':
    unittest.main()
