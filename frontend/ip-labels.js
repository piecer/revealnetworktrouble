import { canonicalIP, LABEL_RECORDS, LABEL, NOTE } from './topology-model.js';
import { compareCanonicalIP } from './common-prefix.js';

export function canonicalIPAddress(value) {
  const address = String(value ?? '').trim();
  return canonicalIP(address) ?? '';
}

export function sortedLabelEntries(labels) {
  return [...labels].sort(([left], [right]) => compareCanonicalIP(left, right));
}

export function truncateCharacters(value, maximum) {
  return [...String(value ?? '').trim()].slice(0, maximum).join('');
}

export function isIPAddress(value) {
  return canonicalIPAddress(value) !== '';
}

// A quoted description can span lines, including lines that look like another IP row.
function* csvRecords(text) {
  let fields = [], value = '', quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === undefined) throw new SyntaxError('Unclosed CSV field');
      if (char !== '"') value += char;
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (char === ',' || char === '\n' || char === '\r' || char === undefined) {
      if (char === ',' || fields.length || value || closed) fields.push(value.trim());
      if (char !== ',' && fields.length) { yield fields; fields = []; }
      value = ''; closed = false;
    } else if ((!value || closed) && /\s/.test(char)) {
      continue;
    } else if (char === '"' && !closed && !value) {
      quoted = true;
    } else {
      if (closed) throw new SyntaxError('Unexpected text after CSV field');
      value += char;
    }
  }
}

export function parseIPLabelImport(text, filename = '') {
  if (filename.toLowerCase().endsWith('.json') || String(text).trim().startsWith('{') || String(text).trim().startsWith('[')) {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.map(row => ({ ip: row.ip || row.address, label: row.label || row.name, note: row.note || row.description || '' }));
    return Object.entries(parsed).map(([ip, value]) => typeof value === 'string' ? { ip, label: value, note: '' } : { ip, label: value?.label || value?.name, note: value?.note || value?.description || '' });
  }
  const records = csvRecords(String(text));
  const header = records.next().value;
  if (!header) return [];
  const first = header.map(value => value.toLowerCase());
  const hasHeader = first.includes('ip') || first.includes('address');
  const ipIndex = hasHeader ? Math.max(first.indexOf('ip'), first.indexOf('address')) : 0;
  const labelIndex = hasHeader ? Math.max(first.indexOf('label'), first.indexOf('name')) : 1;
  const noteIndex = hasHeader ? Math.max(first.indexOf('note'), first.indexOf('description')) : 2;
  const row = fields => ({ ip: fields[ipIndex], label: fields[labelIndex], note: fields[noteIndex] || '' });
  const rows = hasHeader ? [] : [row(header)];
  for (const fields of records) rows.push(row(fields));
  return rows;
}


// Duplicate policy: the last valid plain record for a canonical IP wins.
export function normalizeIPLabelRows(rows, maximum = LABEL_RECORDS) {
  const accepted = new Map(); let invalid = 0; let duplicates = 0;
  if (!Array.isArray(rows)) return { labels: accepted, invalid: 1, omitted: 0 };
  for (const row of rows) {
    const prototype = row && typeof row === 'object' ? Object.getPrototypeOf(row) : undefined;
    if (!row || typeof row !== 'object' || Array.isArray(row) || (prototype !== Object.prototype && prototype !== null)) { invalid++; continue; }
    const ip = canonicalIPAddress(row.ip); const label = truncateCharacters(row.label, LABEL);
    if (!ip || !label) { invalid++; continue; }
    if (accepted.has(ip)) duplicates++;
    accepted.set(ip, { ip, label, note: truncateCharacters(row.note, NOTE) });
  }
  const sorted = sortedLabelEntries(accepted);
  const kept = sorted.slice(0, maximum);
  return { labels: new Map(kept), invalid, omitted: duplicates + Math.max(0, sorted.length - kept.length) };
}
