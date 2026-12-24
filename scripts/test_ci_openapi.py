"""Offline checks for the importable API contract (no extra CI dependencies)."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = ROOT / 'docs/openapi.json'


class OpenAPIContractTests(unittest.TestCase):
    def test_bundle_is_current(self):
        generated = subprocess.check_output([sys.executable, str(ROOT / 'scripts/generate_openapi.py')])
        self.assertTrue(generated == SPEC.read_bytes(), 'refresh docs/openapi.json per docs/TESTING.md')

    def test_tool_surface_and_local_references(self):
        spec = json.loads(SPEC.read_bytes())
        self.assertEqual(spec['security'], [{'bearerAuth': []}])
        self.assertEqual(spec['components']['securitySchemes']['bearerAuth']['scheme'], 'bearer')
        tools = {}
        for path, methods in spec['paths'].items():
            for method, op in methods.items():
                key = op['operationId']
                self.assertNotIn(key, tools)
                tools[key] = (method, path)
                self.assertIn('200', op['responses'])
                if path.startswith('/api/v1/'):
                    self.assertNotIn('security', op)
                    self.assertTrue({'401', '429', '503'} <= op['responses'].keys())
                else:
                    self.assertEqual(op['security'], [])
        self.assertEqual(tools, {
            'getHealth': ('get', '/api/v1/health'), 'getChecks': ('get', '/api/v1/checks'),
            'createReport': ('post', '/api/v1/reports'), 'lookupIPContext': ('post', '/api/v1/ip-context'),
            'checkTLSExpiry': ('post', '/api/v1/tls-expiry'),
            'getLiveness': ('get', '/livez'), 'headLiveness': ('head', '/livez'),
            'getReadiness': ('get', '/readyz'), 'headReadiness': ('head', '/readyz'),
        })

        def check_refs(value):
            if isinstance(value, dict):
                if '$ref' in value:
                    ref = value['$ref']
                    self.assertTrue(ref.startswith('#/components/'), ref)
                    target = spec
                    for part in ref[2:].split('/'):
                        target = target[part]
                    self.assertTrue(target, ref)
                for item in value.values():
                    check_refs(item)
            elif isinstance(value, list):
                for item in value:
                    check_refs(item)

        check_refs(spec)

    def test_operation_specific_errors(self):
        spec = json.loads(SPEC.read_bytes())

        def codes(path, status):
            operation, = spec['paths']['/api/v1/' + path].values()
            name = operation['responses'][str(status)]['$ref'].split('/')[-1]
            response = spec['components']['responses'][name]
            media = response['content']['application/json']
            values = {body['error']['code'] for body in media['schema']['enum']}
            self.assertEqual(values, set(media['examples']))
            self.assertEqual('Retry-After' in response.get('headers', {}), status in (429, 503))
            return values

        for path in ('health', 'checks'):
            self.assertEqual(codes(path, 503), {'server_draining'})
        for path in ('health', 'checks', 'ip-context', 'tls-expiry'):
            self.assertEqual(codes(path, 500), {'internal_error', 'response_serialization_failed'})
        self.assertEqual(codes('ip-context', 422), {'invalid_request'})
        self.assertEqual(codes('tls-expiry', 422), {'invalid_request'})
        self.assertEqual(codes('reports', 422), {'invalid_request', 'network_policy_blocked'})
        self.assertIn('full_response_too_large', codes('reports', 500))
        for path in ('reports', 'ip-context', 'tls-expiry'):
            self.assertIn('body_decode_capacity_unavailable', codes(path, 503))
            self.assertEqual(codes(path, 429), {'rate_limited'})

    def test_tls_expiry_contract(self):
        schemas = json.loads(SPEC.read_bytes())['components']['schemas']
        sites = schemas['TLSExpiryRequest']['properties']['sites']
        self.assertEqual((sites['minItems'], sites['maxItems'], sites['uniqueItems']), (1, 20, True))
        results = schemas['TLSExpiryResponse']['properties']['results']
        self.assertEqual((results['minItems'], results['maxItems']), (1, 20))
        rows = results['items']['oneOf']
        self.assertEqual([set(row['required']) for row in rows], [
            {'address', 'expires_at'}, {'address', 'expires_at', 'error_code'}, {'address', 'error_code'}])
        self.assertEqual(set(rows[1]['properties']['error_code']['enum']),
                         {'tls_certificate_expired', 'tls_certificate_not_yet_valid'})
        for row in rows:
            self.assertFalse(row['additionalProperties'])
            self.assertEqual(row['properties']['address'], sites['items'])

    def test_report_response_is_not_just_an_object(self):
        spec = json.loads(SPEC.read_bytes())
        response = spec['paths']['/api/v1/reports']['post']['responses']['200']
        self.assertEqual(response['content']['application/json']['schema'], {'$ref': '#/components/schemas/report'})
        schemas = spec['components']['schemas']
        self.assertIn('results', schemas['report']['required'])
        compact = schemas['compacttopology']
        self.assertEqual(set(compact['required']), set(compact['properties']) - {'truncation_reasons'})
        self.assertEqual(compact['properties']['schema']['const'], 'compact-v1')
        self.assertEqual(schemas['asninfo']['minProperties'], 1)
        self.assertEqual(schemas['asninfo']['properties']['number']['minimum'], 1)
        dns = next(row for row in schemas['result']['oneOf'] if row['title'] == 'dns_healthy')
        comparison = dns['properties']['details']['properties']['resolver_comparison']
        self.assertEqual(set(comparison['required']), {'comparable', 'match', 'only_system', 'only_reference', 'gap_side'})
        self.assertFalse(comparison['additionalProperties'])

    def test_public_entry_points(self):
        for page in ('README.md', 'README.en.md', 'llms.txt', 'docs/API.md'):
            text = (ROOT / page).read_text(encoding='utf-8')
            for name in ('LLM.md', 'openapi.json'):
                self.assertIn(f'({"" if page.startswith("docs/") else "docs/"}{name})', text, page)
