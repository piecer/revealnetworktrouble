import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compareReports, presentReport } from './diagnostics.js';
import { normalizeReport } from './state.js';

test('diagnostics module compares Go reports independently of application bootstrap', async () => {
  const report = normalizeReport(JSON.parse(await readFile(new URL('../testdata/enrichment-offline-report.json', import.meta.url))));
  const text = compareReports(report, report, 'en');
  assert.match(text, /TRACEROUTE.*1 → 1.*Observation completed → Observation completed.*1 ms → 1 ms/);
  assert.doesNotMatch(text, /Fixture, City|8\.8\.8\.8|1\.1\.1\.1/);
  assert.equal((await import('./app.js')).presentReport, presentReport);
});
