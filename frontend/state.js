'use strict';
import { canonicalPublicIP } from './topology-presentation.js';

const IP_CONTEXT_BYTES = 16384;
const contextInvalid = () => { throw new TypeError('invalid IP context'); };
const contextRequire = value => { if (!value) contextInvalid(); };
const contextMember = (value, members) => typeof value === 'string' && members.split(' ').includes(value);
const contextScalar = value => typeof value === 'string' && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);

// Do not feed numeric tokens to JSON.parse/Number before checking their exact
// decimal value: rounding and underflow can turn a fractional token into an int.
function contextNumber(token) {
  const parts = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
  contextRequire(parts);
  let digits = (parts[2] + (parts[3] || '')).replace(/^0+/, '');
  if (!digits) return 0; // zero is exact even with a 16K-digit exponent
  contextRequire(parts[1] !== '-');
  const rawExponent = (parts[4] || '0').replace(/^([+-]?)0+/, '$1') || '0';
  contextRequire(rawExponent.length <= 6);
  const scale = Number(rawExponent === '+' || rawExponent === '-' ? '0' : rawExponent) - (parts[3]?.length || 0);
  if (scale < 0) {
    contextRequire(-scale < digits.length && /^0*$/.test(digits.slice(scale)));
    digits = digits.slice(0, scale);
  } else {
    contextRequire(digits.length + scale <= 10);
    digits += '0'.repeat(scale);
  }
  contextRequire(digits.length <= 10);
  const value = Number(digits);
  contextRequire(value <= 4294967295);
  return value;
}

function contextJSON(text) {
  let at = 0, tokens = 0;
  const token = () => contextRequire(++tokens <= 16384);
  const ws = () => { while (/[\x20\t\r\n]/.test(text[at] || '\0')) at++; };
  const string = () => {
    token(); const start = at++;
    while (at < text.length) {
      const c = text[at++];
      if (c === '\\') { at++; continue; }
      if (c === '"') {
        const value = JSON.parse(text.slice(start, at));
        contextRequire(contextScalar(value)); return value;
      }
    }
    contextInvalid();
  };
  const read = depth => {
    contextRequire(depth <= 16); ws();
    if (text[at] === '"') return string();
    token();
    if (text[at] === '{') {
      at++; const result = {}; ws();
      if (text[at] !== '}') for (;;) {
        ws(); contextRequire(text[at] === '"'); const key = string();
        contextRequire(!Object.hasOwn(result, key)); ws(); contextRequire(text[at++] === ':');
        Object.defineProperty(result, key, { value: read(depth + 1), enumerable: true, writable: true, configurable: true });
        ws(); if (text[at] === '}') break; contextRequire(text[at++] === ',');
      }
      at++; token(); return result;
    }
    if (text[at] === '[') {
      at++; const result = []; ws();
      if (text[at] !== ']') for (;;) {
        result.push(read(depth + 1)); ws(); if (text[at] === ']') break; contextRequire(text[at++] === ',');
      }
      at++; token(); return result;
    }
    for (const [literal, value] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(literal, at)) { at += literal.length; return value; }
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at));
    contextRequire(number); at += number[0].length; return contextNumber(number[0]);
  };
  const value = read(1); ws(); contextRequire(at === text.length); return value;
}

function contextObject(value, required, optional = '') {
  contextRequire(value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const allowed = (required + ' ' + optional).split(' ').filter(Boolean);
  for (const key of Reflect.ownKeys(descriptors)) {
    const d = descriptors[key];
    contextRequire(typeof key === 'string' && allowed.includes(key) && d.enumerable && Object.hasOwn(d, 'value') && d.value !== null);
  }
  for (const key of required.split(' ').filter(Boolean)) contextRequire(Object.hasOwn(descriptors, key));
  return value;
}
function contextArray(value, max) {
  contextRequire(Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype);
  const ds = Object.getOwnPropertyDescriptors(value), length = ds.length?.value;
  contextRequire(Number.isInteger(length) && length <= max && Reflect.ownKeys(ds).length === length + 1);
  for (let i = 0; i < length; i++) contextRequire(ds[i]?.enumerable && Object.hasOwn(ds[i], 'value'));
  return value;
}
function contextInt(value, max) { contextRequire(Number.isInteger(value) && value >= 0 && value <= max); return value; }
function contextStamp(value) {
  contextRequire(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && !value.startsWith('0000'));
  const time = Date.parse(value);
  contextRequire(Number.isFinite(time) && new Date(time).toISOString() === value); return time;
}
function contextIP(value) {
  contextRequire(typeof value === 'string' && value.length <= 39);
  if (!value.includes(':')) {
    const parts = value.split('.');
    contextRequire(parts.length === 4 && parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && +p <= 255));
    return { width: 32, bits: parts.reduce((n, p) => (n << 8n) | BigInt(p), 0n) };
  }
  contextRequire(/^[a-f0-9:]+$/.test(value));
  const canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  contextRequire(canonical === value);
  const [a, b] = value.split('::'), left = a ? a.split(':') : [], right = b ? b.split(':') : [];
  const words = value.includes('::') ? [...left, ...Array(8-left.length-right.length).fill('0'), ...right] : left;
  const bits = words.reduce((n, word) => (n << 16n) | BigInt('0x'+word), 0n);
  contextRequire(bits >> 32n !== 65535n); return { width: 128, bits };
}
function contextCount(value, count, max) {
  contextRequire(value.status === 'ok' ? count >= 1 && count <= max && value.omitted === 0
    : value.status === 'limited' ? count === max && value.omitted > 0 : count === 0 && value.omitted === 0);
}

// Validate original closed descriptors before reading or copying any field.
// This direct-object seam rejects accessors/hidden keys/symbols/holes without hooks.
export function normalizeIPContext(value, requestedAddress) {
  const query = contextIP(requestedAddress);
  contextRequire(canonicalPublicIP(requestedAddress) === requestedAddress);
  const root = contextObject(value, 'schema_version address source fetched_at expires_at reverse_dns registration routing');
  contextRequire(contextInt(root.schema_version, 1) === 1 && root.address === requestedAddress && contextMember(root.source, 'upstream cache'));
  const fetched = contextStamp(root.fetched_at), expires = contextStamp(root.expires_at);
  const timed = (v, source, key = 'fetched_at') => contextRequire(v.source === source && contextStamp(v[key]) <= fetched);
  const rev = contextObject(root.reverse_dns, 'status source fetched_at names omitted');
  timed(rev, 'system_resolver');
  contextRequire(contextMember(rev.status, 'ok limited not_found timeout unavailable invalid_response'));
  const names = contextArray(rev.names, 8); contextInt(rev.omitted, 56); contextCount(rev, names.length, 8);
  let previous = '', transient = !contextMember(rev.status, 'ok limited not_found');
  for (const v of names) {
    const n = contextObject(v, 'name forward_status');
    contextRequire(typeof n.name === 'string' && n.name.length <= 253 && n.name > previous && n.name.split('.').every(label => label.length >= 1 && label.length <= 63 && /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/.test(label)));
    contextRequire(contextMember(n.forward_status, 'confirmed mismatch not_found timeout unavailable invalid_response limited'));
    transient ||= !contextMember(n.forward_status, 'confirmed mismatch not_found limited'); previous = n.name;
  }
  const facts = 'start_address end_address handle name type country organization registered_at updated_at';
  const reg = contextObject(root.registration, 'status source fetched_at', 'registry '+facts);
  timed(reg, 'rdap'); contextRequire(contextMember(reg.status, 'ok not_found timeout unavailable rate_limited invalid_response'));
  if (Object.hasOwn(reg, 'registry')) contextRequire(contextMember(reg.registry, 'arin apnic ripe lacnic afrinic'));
  if (reg.status === 'ok') {
    const start = contextIP(reg.start_address), end = contextIP(reg.end_address);
    contextRequire(start.width === query.width && end.width === query.width && start.bits <= query.bits && end.bits >= query.bits);
    let textBytes = 0;
    for (const key of ['handle', 'name', 'type', 'country', 'organization']) if (Object.hasOwn(reg, key)) {
      const text = reg[key]; contextRequire(contextScalar(text) && text.length > 0);
      const size = new TextEncoder().encode(text).length; contextRequire(size <= 256); textBytes += size;
      if (key === 'country') contextRequire(/^[A-Z]{2}$/.test(text));
    }
    contextRequire(textBytes <= 1536);
    for (const key of ['registered_at', 'updated_at']) if (Object.hasOwn(reg, key)) contextStamp(reg[key]);
  } else for (const key of facts.split(' ')) contextRequire(!Object.hasOwn(reg, key));
  transient ||= !contextMember(reg.status, 'ok not_found');
  const routing = contextObject(root.routing, 'status source fetched_at origins omitted', 'prefix');
  timed(routing, 'ripe_ris'); contextRequire(contextMember(routing.status, 'ok limited not_found timeout unavailable rate_limited invalid_response'));
  const origins = contextArray(routing.origins, 4); contextInt(routing.omitted, 60); contextCount(routing, origins.length, 4);
  if (contextMember(routing.status, 'ok limited')) {
    contextRequire(typeof routing.prefix === 'string');
    const [ip, mask, ...extra] = routing.prefix.split('/'), network = contextIP(ip);
    contextRequire(!extra.length && /^(0|[1-9]\d{0,2})$/.test(mask) && +mask <= query.width && network.width === query.width);
    const shift = BigInt(query.width - Number(mask));
    contextRequire(network.bits >> shift << shift === network.bits && query.bits >> shift === network.bits >> shift);
  } else contextRequire(!Object.hasOwn(routing, 'prefix'));
  transient ||= !contextMember(routing.status, 'ok limited not_found');
  let previousASN = 0;
  for (const v of origins) {
    const origin = contextObject(v, 'asn rpki'); contextInt(origin.asn, 4294967295); contextRequire(origin.asn > previousASN); previousASN = origin.asn;
    const rpki = contextObject(origin.rpki, 'status source checked_at', 'validity'); timed(rpki, 'ripe_rpki', 'checked_at');
    contextRequire(contextMember(rpki.status, 'ok timeout unavailable rate_limited invalid_response'));
    if (rpki.status === 'ok') contextRequire(contextMember(rpki.validity, 'valid invalid_asn invalid_length unknown'));
    else { contextRequire(!Object.hasOwn(rpki, 'validity')); transient = true; }
  }
  contextRequire(expires - fetched === (transient ? 30000 : 300000));
  // Go encoding/json escapes HTML and U+2028/U+2029; its newline counts too.
  const canonical = JSON.stringify(root).replace(/[<>&\u2028\u2029]/g, c => '\\u'+c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n';
  contextRequire(new TextEncoder().encode(canonical).length <= IP_CONTEXT_BYTES);
  return JSON.parse(canonical);
}

// Supplemental snapshots never enter the diagnostic report model. Accept bytes,
// not already-decoded strings: replacement UTF-8 would erase malformed input.
export function parseIPContext(bytes, requestedAddress) {
  contextRequire(bytes instanceof Uint8Array && bytes.byteLength <= IP_CONTEXT_BYTES);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return normalizeIPContext(contextJSON(text), requestedAddress);
}

export function createIPContextController({ fetchImpl = globalThis.fetch, clock = () => Date.now(),
  monotonicClock = () => performance.now(),
  setTimer = setTimeout, clearTimer = clearTimeout, onChange = () => {}, isCurrentOwner = () => true } = {}) {
  let owner = null, generation = 0, alive = true, flight = null, state = Object.freeze({ phase: 'idle' });
  const cache = new Map();
  const publish = next => { state = Object.freeze(next); onChange(state); };
  const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
  const stopBody = request => {
    const body = request.reader || request.body;
    if (!body || request.bodyCancelled) return;
    request.bodyCancelled = true;
    // A pending read can settle before the source's cancel callback. Retain one
    // cleanup promise under this flight, never a detached cancellation queue.
    try { request.cleanup = Promise.resolve(body.cancel()).catch(() => {}); } catch { /* no raw transport errors in UI */ }
  };
  const clearDeadline = request => { try { clearTimer(request.timer); } catch { /* authority remains revoked */ } };
  const revoke = () => {
    generation++;
    if (flight) {
      clearDeadline(flight); flight.controller.abort(); stopBody(flight); flight.settle(false);
    }
  };
  const sameScope = (a, b) => a && b && a.report === b.report && a.apiBaseURL === b.apiBaseURL && a.authRevision === b.authRevision && a.token === b.token;
  const cached = address => {
    const value = cache.get(address);
    if (!value || Date.parse(value.expires_at) <= clock()) { cache.delete(address); return null; }
    cache.delete(address); cache.set(address, value); return value;
  };
  const owns = request => alive && generation === request.generation && owner === request.owner && isCurrentOwner(request.owner);
  const live = request => owns(request) && !request.controller.signal.aborted && monotonicClock() < request.deadline;
  return {
    setOwner(next) {
      if (!alive) return;
      if (sameScope(owner, next) && owner.address === next.address) return;
      if (!sameScope(owner, next)) cache.clear();
      revoke(); owner = next ? { ...next } : null;
      const value = owner && cached(owner.address);
      publish(value ? { phase: 'ready', value, appCache: true } : { phase: 'idle' });
    },
    getState: () => state,
    cancel() { if (!alive) return; revoke(); publish({ phase: 'cancelled' }); },
    async query() {
      if (!alive || !owner || !isCurrentOwner(owner)) return false;
      try { contextIP(owner.address); contextRequire(canonicalPublicIP(owner.address) === owner.address); }
      catch { publish({ phase: 'ineligible' }); return false; }
      // Keep the actual underlying operation charged even after UI cancellation.
      if (flight) return false;
      const saved = cached(owner.address);
      if (saved) { publish({ phase: 'ready', value: saved, appCache: true }); return true; }
      let url;
      try { url = new URL(owner.apiBaseURL); contextRequire(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash); }
      catch { publish({ phase: 'unavailable' }); return false; }
      if (owner.token && url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        publish({ phase: 'insecure-auth' }); return false;
      }
      const request = { owner, generation, controller: new AbortController(), deadline: monotonicClock() + 10000, reader: null, bodyCancelled: false };
      let settled = false;
      const result = new Promise(resolve => { request.settle = value => { if (!settled) { settled = true; resolve(value); } }; });
      flight = request;
      const timeout = () => {
        if (flight !== request || settled) return;
        // Wake pending operations; monotonic admission also fences delayed timers.
        if (owns(request) && !request.controller.signal.aborted) publish({ phase: 'timeout' });
        request.controller.abort(); stopBody(request); clearDeadline(request); request.settle(false);
      };
      try { request.timer = setTimer(timeout, 10000); }
      catch { flight = null; request.settle(false); publish({ phase: 'unavailable' }); return result; }
      publish({ phase: 'loading' });
      void (async () => {
        try {
          if (!live(request)) return;
          const headers = { 'Content-Type': 'application/json' };
          if (request.owner.token) headers.Authorization = `Bearer ${request.owner.token}`;
          if (!live(request)) return;
          const response = await fetchImpl(`${request.owner.apiBaseURL}/api/v1/ip-context`, {
            method: 'POST', headers, body: JSON.stringify({ address: request.owner.address }),
            redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: request.controller.signal
          });
          request.body = response.body;
          const discard = () => stopBody(request);
          if (!live(request)) { discard(); return; }
          if (response.redirected || response.status !== 200) {
            discard();
            if (live(request)) publish({ phase: response.status === 404 ? 'unsupported' : response.status === 401 ? 'unauthorized' : response.status === 429 ? 'rate-limited' : response.status === 503 ? 'busy' : 'unavailable' }); return;
          }
          const declared = response.headers?.get?.('Content-Length');
          if (declared !== null && declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > IP_CONTEXT_BYTES)) { discard(); contextInvalid(); }
          contextRequire(response.body?.getReader);
          if (!live(request)) { discard(); return; }
          request.reader = response.body.getReader();
          const bytes = new Uint8Array(IP_CONTEXT_BYTES); let length = 0;
          for (;;) {
            if (!live(request)) { stopBody(request); return; }
            const { done, value } = await request.reader.read();
            if (!live(request)) { stopBody(request); return; }
            if (done) break;
            contextRequire(value instanceof Uint8Array && length + value.byteLength <= IP_CONTEXT_BYTES);
            bytes.set(value, length); length += value.byteLength;
          }
          if (!live(request)) return;
          const value = freeze(parseIPContext(bytes.subarray(0, length), request.owner.address));
          const unexpired = Date.parse(value.expires_at) > clock();
          if (!live(request)) return;
          if (unexpired) {
            cache.delete(value.address); cache.set(value.address, value);
            while (cache.size > 64) cache.delete(cache.keys().next().value);
          }
          publish({ phase: 'ready', value, appCache: false }); request.settle(true);
        } catch (error) {
          stopBody(request);
          if (live(request)) publish({ phase: error instanceof TypeError || error instanceof SyntaxError ? 'invalid-response' : 'unavailable' });
        } finally {
          if (owns(request) && !request.controller.signal.aborted && monotonicClock() >= request.deadline) timeout();
          clearDeadline(request);
          request.settle(false);
          if (request.cleanup) await request.cleanup;
          if (request.reader) { try { request.reader.releaseLock(); } catch { /* a cancelled stream may retain a pending read */ } }
          if (flight === request) flight = null;
        }
      })();
      return result;
    },
    destroy() { if (!alive) return; revoke(); alive = false; owner = null; cache.clear(); state = Object.freeze({ phase: 'idle' }); }
  };
}

const REQUEST_PHASES = Object.freeze(['idle', 'loading', 'ready', 'error', 'cancelled']);
const ERROR_KINDS = Object.freeze(['http', 'network', 'timeout', 'invalid-response', 'cancelled']);
const SCHEMA_LIMITS = Object.freeze({
  responseBytes: 8 * 1024 * 1024,
  string: 4096,
  errorCode: 128,
  results: 20,
  findings: 64,
  evidence: 64,
  actions: 64,
  coverage: 128,
  topologyNodes: 1024,
  topologyLinks: 2048,
  reportTopologyNodes: 8192,
  reportTopologyLinks: 16384,
  reportStringChars: 1000000,
  reportContainers: 32768,
  detailArray: 2048,
  detailKeys: 256,
  detailDepth: 8
});

const PURPOSES = new Set(['diagnostics', 'topology']);
const KINDS = new Set(['dns', 'tcp', 'http', 'https', 'traceroute', 'ssh', 'smtp', 'submission', 'smtps', 'imap', 'imaps', 'pop3', 'pop3s']);
const STATUSES = new Set(['healthy', 'degraded', 'unreachable']);
const VERDICTS = new Set(['healthy', 'attention', 'inconclusive']);
const SEVERITIES = new Set(['critical', 'warning', 'info']);
const CONFIDENCES = new Set(['direct', 'corroborated', 'limited']);
const CATEGORIES = new Set(['name_resolution', 'connectivity', 'application', 'security', 'routing', 'execution', 'input']);
const PROVENANCES = new Set(['result', 'details']);
const COVERAGE_CODES = new Set(['configuration_disabled', 'malformed_details', 'missing_details', 'unsupported_details']);
const ENRICHMENT_SOURCES = new Set(['disabled', 'upstream', 'cache', 'mixed', 'none']);
const ENRICHMENT_FAILURE_RETRYABLE = Object.freeze({
  busy: true,
  cancelled: false,
  malformed: false,
  not_found: false,
  policy: false,
  rate_limited: true,
  timeout: true,
  unavailable: true
});
const ENRICHMENT_FAILURE_KINDS = Object.freeze(Object.keys(ENRICHMENT_FAILURE_RETRYABLE));
const TOPOLOGY_STATUSES = new Set(['healthy', 'degraded', 'unknown', 'failure']);
const COMPACT_NODE_KINDS = new Set(['local', 'ip', 'hostname', 'unknown']);
const COMPACT_TRUNCATION_REASONS = Object.freeze(['node_limit', 'link_limit', 'response_size', 'geo_metadata_limit']);
const COMPACT_MAX_ROUTES = SCHEMA_LIMITS.results * 10;
const COMPACT_LIMITS = Object.freeze({ nodes: 500, links: 1000, maxResponseBytesExclusive: 1 << 20, maxGeoBundleBytes: 4096 });
const FINDING_CODES = new Set([
  'dns_resolution_failed', 'endpoint_connect_failed', 'http_slow_server_response', 'http_unexpected_status',
  'intermittent_connectivity', 'invalid_target', 'local_resolver_divergence',
  'execution_timeout', 'execution_cancelled', 'service_greeting_unverified', 'tls_downgrade', 'tls_certificate_expired',
  'tls_certificate_expiring', 'tls_certificate_not_yet_valid', 'tls_handshake_failed',
  'tls_hostname_mismatch', 'tls_untrusted', 'target_policy_blocked',
  'traceroute_unreachable', 'traceroute_partial_reachability', 'traceroute_path_degraded',
  'traceroute_path_unstable', 'traceroute_execution_failed', 'traceroute_unavailable', 'checker_panic',
  'checker_capacity_unavailable'
]);
const COMMON_TERMINAL_RESULT_ERRORS = new Set([
  'cancelled', 'checker_capacity_unavailable', 'checker_panic',
  'connection_failed', 'network_policy_blocked', 'timeout'
]);
const SERVICE_KINDS = new Set(['imap', 'imaps', 'pop3', 'pop3s', 'smtp', 'smtps', 'ssh', 'submission']);
const PLAIN_SERVICE_KINDS = new Set(['imap', 'pop3', 'smtp', 'ssh', 'submission']);
const TLS_SERVICE_KINDS = new Set(['imaps', 'pop3s', 'smtps']);
const TLS_FAILURE_KINDS = new Set(['https', 'imaps', 'pop3s', 'smtps']);
const TLS_FAILURE_CODES = new Set([
  'tls_certificate_expired', 'tls_certificate_not_yet_valid', 'tls_handshake_failed',
  'tls_hostname_mismatch', 'tls_untrusted'
]);
const INVALID_ADDRESS_RESULT_KINDS = new Set(['imaps', 'pop3s', 'smtps', 'traceroute']);
const TRACEROUTE_DETAILED_ERRORS = new Set([
  '', 'destination_unreached', 'timeout', 'traceroute_execution_incomplete', 'traceroute_failed'
]);
const FINDING_PRESENTATIONS = Object.freeze({
  checker_panic: Object.freeze({
    title: 'Checker execution failed',
    summary: 'The checker stopped unexpectedly, so service health was not established.'
  }),
  checker_capacity_unavailable: Object.freeze({
    title: 'Checker capacity was unavailable',
    summary: 'The bounded checker supervisor had no execution slot, so service health was not established.'
  }),
  traceroute_unavailable: Object.freeze({
    title: 'Traceroute unavailable',
    summary: 'No functional traceroute capability was established at startup, so route health was not observed.'
  })
});
const API_ERROR_REGISTRY = new Map([
  [503, 'body_decode_capacity_unavailable', true, true, 'request body decode capacity is temporarily unavailable'],
  [500, 'compact_response_too_large', true, false, 'compact report response exceeds the size limit'],
  [500, 'full_response_too_large', true, false, 'full report response exceeds the size limit'],
  [500, 'internal_error', true, false, 'report could not be generated'],
  [400, 'invalid_json', false, false, 'request body must be a valid JSON report request'],
  [422, 'invalid_request', false, false, 'request is invalid'],
  [405, 'unmatched', false, false, 'route not found'],
  [422, 'network_policy_blocked', false, false, 'target is not allowed in public mode'],
  [429, 'rate_limited', true, true, 'per-client request limit exceeded'],
  [413, 'request_too_large', false, false, 'request body exceeds the size limit'],
  [500, 'response_serialization_failed', true, false, 'report response could not be serialized'],
  [404, 'unmatched', false, false, 'route not found'],
  [503, 'server_busy', true, true, 'report capacity is temporarily unavailable'],
  [503, 'server_draining', true, true, 'server is draining and temporarily unavailable'],
  [401, 'unauthorized', false, false, 'valid API credentials are required'],
  [503, 'write_capacity_unavailable', true, false, 'report response write capacity is temporarily unavailable']
].map(([status, code, retryable, retryAfter, message]) => [
  `${status}\u0000${code}`, Object.freeze({ status, code, retryable, retryAfter, message })
]));
const INVALID_SERVER_ERROR = Object.freeze({
  code: 'invalid_server_response', message: 'The server returned an invalid error response.'
});
const API_ERROR_WIRE_LIMITS = Object.freeze({
  bodyUTF16Units: 64 * 1024,
  depth: 2,
  tokens: 10,
  properties: 3,
  stringUTF16Units: 128
});

function parseStrictAPIErrorJSON(body) {
  if (typeof body !== 'string' || body.length > API_ERROR_WIRE_LIMITS.bodyUTF16Units) throw new SyntaxError('invalid API error JSON');
  let index = 0;
  let depth = 0;
  let tokens = 0;
  let properties = 0;
  const malformed = () => { throw new SyntaxError('invalid API error JSON'); };
  const countToken = () => { if (++tokens > API_ERROR_WIRE_LIMITS.tokens) malformed(); };
  const skipWhitespace = () => {
    while (index < body.length) {
      const code = body.charCodeAt(index);
      if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) break;
      index++;
    }
  };
  const expect = character => {
    skipWhitespace();
    if (body[index] !== character) malformed();
    index++;
  };
  const hexUnit = at => {
    if (at + 4 > body.length) malformed();
    let value = 0;
    for (let offset = 0; offset < 4; offset++) {
      const code = body.charCodeAt(at + offset);
      const digit = code >= 48 && code <= 57 ? code - 48
        : code >= 65 && code <= 70 ? code - 55
          : code >= 97 && code <= 102 ? code - 87 : -1;
      if (digit < 0) malformed();
      value = value * 16 + digit;
    }
    return value;
  };
  const readString = () => {
    skipWhitespace();
    countToken();
    if (body[index++] !== '"') malformed();
    const parts = [];
    let units = 0;
    const appendUnit = value => {
      if (++units > API_ERROR_WIRE_LIMITS.stringUTF16Units) malformed();
      parts.push(String.fromCharCode(value));
    };
    while (index < body.length) {
      let unit = body.charCodeAt(index++);
      if (unit === 0x22) return parts.join('');
      if (unit < 0x20) malformed();
      if (unit === 0x5c) {
        if (index >= body.length) malformed();
        const escape = body[index++];
        const simple = { '"': 0x22, '\\': 0x5c, '/': 0x2f, b: 0x08, f: 0x0c, n: 0x0a, r: 0x0d, t: 0x09 };
        if (Object.hasOwn(simple, escape)) {
          unit = simple[escape];
        } else if (escape === 'u') {
          unit = hexUnit(index);
          index += 4;
          if (unit >= 0xd800 && unit <= 0xdbff) {
            if (body[index] !== '\\' || body[index + 1] !== 'u') malformed();
            const low = hexUnit(index + 2);
            if (low < 0xdc00 || low > 0xdfff) malformed();
            index += 6;
            appendUnit(unit);
            appendUnit(low);
            continue;
          }
          if (unit >= 0xdc00 && unit <= 0xdfff) malformed();
        } else malformed();
      } else if (unit >= 0xd800 && unit <= 0xdbff) {
        if (index >= body.length) malformed();
        const low = body.charCodeAt(index++);
        if (low < 0xdc00 || low > 0xdfff) malformed();
        appendUnit(unit);
        appendUnit(low);
        continue;
      } else if (unit >= 0xdc00 && unit <= 0xdfff) malformed();
      appendUnit(unit);
    }
    malformed();
  };
  const beginObject = () => {
    skipWhitespace();
    countToken();
    if (body[index++] !== '{' || ++depth > API_ERROR_WIRE_LIMITS.depth) malformed();
  };
  const endObject = () => {
    skipWhitespace();
    countToken();
    if (body[index++] !== '}' || depth-- <= 0) malformed();
  };
  const readName = seen => {
    const name = readString();
    if (++properties > API_ERROR_WIRE_LIMITS.properties || seen.has(name)) malformed();
    seen.add(name);
    expect(':');
    return name;
  };

  beginObject();
  const rootNames = new Set();
  let parsed = null;
  skipWhitespace();
  if (body[index] !== '}') {
    while (true) {
      const name = readName(rootNames);
      if (name !== 'error') malformed();
      beginObject();
      const errorNames = new Set();
      let code;
      let message;
      skipWhitespace();
      if (body[index] !== '}') {
        while (true) {
          const field = readName(errorNames);
          if (field === 'code') code = readString();
          else if (field === 'message') message = readString();
          else malformed();
          skipWhitespace();
          if (body[index] !== ',') break;
          index++;
        }
      }
      endObject();
      if (code === undefined || message === undefined) malformed();
      parsed = { code, message };
      skipWhitespace();
      if (body[index] !== ',') break;
      index++;
    }
  }
  endObject();
  skipWhitespace();
  countToken();
  if (index !== body.length || parsed === null || depth !== 0) malformed();
  return parsed;
}

function schemaError(path, message) {
  return new TypeError(`invalid response schema at ${path}: ${message}`);
}

function rejectAccessors(value, path, arrayPath = false) {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (arrayPath && key === 'length') continue;
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, key).value;
    if (!Object.hasOwn(descriptor, 'value')) {
      const suffix = typeof key === 'symbol' ? `[${String(key)}]` : arrayPath ? `[${key}]` : `.${key}`;
      throw schemaError(`${path}${suffix}`, 'accessor properties are not supported');
    }
  }
}

function object(value, path) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw schemaError(path, 'expected object');
  if (Object.getPrototypeOf(value) !== Object.prototype) throw schemaError(path, 'expected a plain object');
  rejectAccessors(value, path);
  return value;
}

function array(value, path, max) {
  if (!Array.isArray(value)) throw schemaError(path, 'expected array');
  if (Object.getPrototypeOf(value) !== Array.prototype) throw schemaError(path, 'expected a plain array');
  rejectAccessors(value, path, true);
  if (value.length > max) throw schemaError(path, `exceeds limit ${max}`);
  return value;
}

function text(value, path, { required = true, max = SCHEMA_LIMITS.string } = {}) {
  if (typeof value !== 'string') throw schemaError(path, 'expected string');
  if (value.length > max) throw schemaError(path, `exceeds limit ${max}`);
  if (required && value.length === 0) throw schemaError(path, 'must not be empty');
  return value;
}

function optionalText(value, path, options) {
  return value === undefined || value === null || value === '' ? '' : text(value, path, { required: false, ...options });
}

function enumValue(value, allowed, path) {
  if (typeof value !== 'string' || !allowed.has(value)) throw schemaError(path, 'unsupported value');
  return value;
}

function integer(value, path, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw schemaError(path, 'expected bounded integer');
  return value;
}

function finite(value, path, min = 0, max = Number.MAX_VALUE) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw schemaError(path, 'expected bounded finite number');
  return value;
}

function boolean(value, path) {
  if (typeof value !== 'boolean') throw schemaError(path, 'expected boolean');
  return value;
}

function timestamp(value, path) {
  const result = text(value, path);
  if (!Number.isFinite(Date.parse(result))) throw schemaError(path, 'expected timestamp');
  return result;
}

function utcTimestamp(value, path, canonicalSeconds = false) {
  const result = text(value, path);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(result);
  if (!match || (canonicalSeconds && match[7] !== undefined) || !Number.isFinite(Date.parse(result))) {
    throw schemaError(path, 'expected canonical UTC timestamp');
  }
  const [, year, month, day, hour, minute, second] = match.map((part, index) => index === 0 || part === undefined ? part : Number(part));
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  parsed.setUTCHours(hour, minute, second, 0);
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day ||
      parsed.getUTCHours() !== hour || parsed.getUTCMinutes() !== minute || parsed.getUTCSeconds() !== second) {
    throw schemaError(path, 'expected canonical UTC timestamp');
  }
  return result;
}

function createRequestLane(purpose) {
  if (!PURPOSES.has(purpose)) throw new TypeError('purpose must be diagnostics or topology');
  return { purpose, phase: 'idle', inputSignature: '', active: null, result: null, error: null, cancellation: null };
}

function eventType(value) {
  return String(value || '').trim().toUpperCase().replaceAll('-', '_');
}

function ownsRequest(state, ownerId, signature) {
  return Boolean(state && state.phase === 'loading' && state.active &&
    state.active.ownerId === ownerId && state.active.inputSignature === signature && state.inputSignature === signature);
}

function transitionRequest(state, event) {
  object(state, 'state');
  object(event, 'event');
  const type = eventType(event.type);
  if (type === 'INPUT_CHANGED' || type === 'INPUT_INVALIDATED') {
    return { ...state, phase: 'idle', inputSignature: String(event.inputSignature ?? event.signature ?? ''), active: null, result: null, error: null, cancellation: null };
  }
  if (type === 'REQUEST_STARTED' || type === 'START') {
    const signature = String(event.inputSignature ?? event.signature ?? '');
    const ownerId = String(event.ownerId ?? '');
    if (!ownerId || !signature) throw new TypeError('request start requires ownerId and inputSignature');
    return { ...state, phase: 'loading', inputSignature: signature, active: { ownerId, inputSignature: signature, startedAt: finite(event.startedAt ?? Date.now(), 'event.startedAt') }, result: null, error: null, cancellation: null };
  }
  if (type === 'REQUEST_FINALIZED' || type === 'FINALIZE') {
    if (!state.active || state.active.ownerId !== event.ownerId) return state;
    if (event.inputSignature !== undefined && state.active.inputSignature !== event.inputSignature) return state;
    return { ...state, active: null };
  }
  const signature = String(event.inputSignature ?? event.signature ?? '');
  if (!ownsRequest(state, event.ownerId, signature)) return state;
  if (type === 'REQUEST_SUCCEEDED' || type === 'SUCCESS') {
    return { ...state, phase: 'ready', result: { ownerId: event.ownerId, inputSignature: signature, report: event.report, completedAt: finite(event.completedAt ?? Date.now(), 'event.completedAt') }, error: null, cancellation: null };
  }
  if (type === 'REQUEST_FAILED' || type === 'FAILURE' || type === 'ERROR') {
    return { ...state, phase: 'error', result: null, error: normalizeRequestError(event.error), cancellation: null };
  }
  if (type === 'REQUEST_CANCELLED' || type === 'CANCEL') {
    const reason = event.reason ?? 'user';
    if (!['user', 'navigation', 'input-change'].includes(reason)) throw new TypeError('unsupported cancellation reason');
    return { ...state, phase: 'cancelled', result: null, error: null, cancellation: { reason } };
  }
  throw new TypeError(`unsupported request event: ${event.type}`);
}

function rawAPIBase(raw) {
  return raw.apiBaseURL ?? raw.apiBaseUrl ?? raw.apiURL ?? raw.api_url ?? raw.apiBase ?? '';
}

export const TLS_SITE_KEY = 'checknetwork.tls-sites.v1';
export const TLS_SITE_LIMIT = 100;
export const TLS_BATCH_SIZE = 20;

// Save and send the authority only. Reject browser repairs such as 127.1 ->
// 127.0.0.1 and backslashes so that operators inspect the intended host.
export function tlsOrigin(value) {
  const raw = value.trim().replace(/^https:\/\//i, '');
  const authority = raw.split(/[/?#]/, 1)[0];
  if (!authority || /[@%]/.test(authority) || /[\s\\\x00-\x1f\x7f]/.test(raw) || authority.endsWith(':')) throw new TypeError('invalid site');
  const url = new URL(`https://${raw}`);
  const host = url.hostname;
  if (url.port === '0') throw new TypeError('invalid port');
  if (host.startsWith('[')) contextIP(host.slice(1, -1));
  else if (/^[0-9.]+$/.test(host)) {
    if (authority.split(':')[0] !== host) throw new TypeError('ambiguous address');
  } else if (host.length > 253 || host.split('.').some(part => !/^[a-z0-9-]{1,63}$/.test(part) || part.startsWith('-') || part.endsWith('-'))) {
    throw new TypeError('invalid hostname');
  }
  return url.origin;
}

export function savedTLSSites(raw) {
  if (raw === null) return [];
  if (raw.length > 32768) throw new RangeError('site list too large');
  const sites = JSON.parse(raw);
  if (!Array.isArray(sites) || sites.length > TLS_SITE_LIMIT || new Set(sites).size !== sites.length ||
      sites.some(site => typeof site !== 'string' || tlsOrigin(site) !== site)) throw new TypeError('invalid site list');
  return sites;
}

const TLS_FAILURES = new Set(['tls_hostname_mismatch', 'tls_untrusted', 'tls_handshake_failed', 'connection_failed',
  'network_policy_blocked', 'timeout', 'cancelled', 'checker_panic', 'checker_capacity_unavailable']);

// A result is a snapshot at server verification time, not the browser's clock.
export function parseTLSExpiry(body, sites) {
  const value = contextObject(contextJSON(body), 'checked_at results');
  const checked = contextStamp(value.checked_at);
  contextRequire(contextArray(value.results, TLS_BATCH_SIZE).length === sites.length);
  return value.results.map((row, i) => {
    contextObject(row, 'address', 'expires_at error_code');
    contextRequire(row.address === sites[i]);
    const code = row.error_code;
    const dated = code === undefined || code === 'tls_certificate_expired' || code === 'tls_certificate_not_yet_valid';
    contextRequire(dated || (TLS_FAILURES.has(code) && row.expires_at === undefined));
    const expires = dated ? contextStamp(row.expires_at) : null;
    if (dated) contextRequire((expires <= checked) === (code === 'tls_certificate_expired'));
    const days = dated ? Math.ceil((expires - checked) / 86400000) : null;
    const state = code === 'tls_certificate_expired' ? 'expired' : code ? 'failed' : days <= 7 ? 'week' : days <= 30 ? 'month' : 'later';
    return { address: row.address, checked, expires, code, days, state };
  });
}

export function canonicalAPIBase(value) {
  let url;
  try { url = new URL(String(value).trim()); } catch { throw new TypeError('API base must be a valid URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('API base must use HTTP or HTTPS');
  if (url.username || url.password || url.search || url.hash) throw new TypeError('API base must not contain credentials, query, or fragment');
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.toString().replace(/\/$/, '');
}

function numericInteger(value, name, min, max, fallback) {
  if ((value === undefined || value === null || value === '') && fallback !== undefined) return fallback;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new TypeError(`${name} must be an integer from ${min} to ${max}`);
  return number;
}

const RECORD_TYPES = new Set(['A', 'MX', 'TXT', 'CNAME', 'NS']);

function canonicalDiagnosticsInput(raw) {
  object(raw, 'input');
  const targets = array(raw.targets, 'input.targets', 20).map((target, index) => {
    object(target, `input.targets[${index}]`);
    const kind = String(target.kind ?? '').trim();
    const address = String(target.address ?? '').trim();
    if (!KINDS.has(kind) || !address || address.length > SCHEMA_LIMITS.string) throw new TypeError('invalid diagnostic target');
    const expected = numericInteger(target.expected_status ?? target.expectedStatus, 'expected_status', 0, 599, 0);
    const normalized = { kind, address, expected_status: expected };
    if (Object.hasOwn(target, 'compare_families')) {
      if (kind !== 'tcp' || typeof target.compare_families !== 'boolean') throw new TypeError('invalid family option');
      if (target.compare_families) normalized.compare_families = true;
    }
    if (Object.hasOwn(target, 'dns_record')) {
      if (kind !== 'dns' || !RECORD_TYPES.has(target.dns_record)) throw new TypeError('invalid record selection');
      normalized.dns_record = target.dns_record;
    }
    if (kind === 'traceroute') normalized.attempts = numericInteger(target.attempts, 'attempts', 1, 10, 5);
    if (Object.hasOwn(target, 'samples')) {
      if (kind === 'traceroute' || !['number', 'string'].includes(typeof target.samples)) throw new TypeError('invalid samples');
      const samples = numericInteger(target.samples, 'samples', 1, MAX_SAMPLES);
      if (samples > 1) normalized.samples = samples;
    }
    return normalized;
  });
  const bearer = raw.bearer ?? raw.bearerToken ?? raw.token;
  return {
    apiBaseURL: canonicalAPIBase(rawAPIBase(raw)),
    targets,
    timeout_ms: numericInteger(raw.timeout_ms ?? raw.timeoutMS ?? raw.timeout, 'timeout_ms', 100, 30000, 5000),
    authEnabled: Boolean(raw.authEnabled ?? raw.auth_enabled ?? (typeof bearer === 'string' && bearer.length > 0))
  };
}

function canonicalTopologyInput(raw) {
  object(raw, 'input');
  const source = raw.addresses ?? raw.targets;
  const seen = new Set();
  const addresses = [];
  for (const item of array(source, 'input.addresses', 20)) {
    const address = String(typeof item === 'object' && item !== null ? item.address : item).trim();
    if (!address || address.length > SCHEMA_LIMITS.string) throw new TypeError('invalid topology address');
    if (!seen.has(address)) { seen.add(address); addresses.push(address); }
  }
  return {
    apiBaseURL: canonicalAPIBase(rawAPIBase(raw)),
    addresses,
    attempts: numericInteger(raw.attempts, 'attempts', 1, 10, 5),
    timeout_ms: numericInteger(raw.timeout_ms ?? raw.timeoutMS ?? raw.timeout, 'timeout_ms', 100, 30000, 5000),
    authEnabled: Boolean(raw.authEnabled ?? raw.auth_enabled)
  };
}

function inputSignature(purpose, canonicalInput, authRevision = 0) {
  if (!PURPOSES.has(purpose)) throw new TypeError('invalid purpose');
  const input = purpose === 'diagnostics'
    ? canonicalDiagnosticsInput(canonicalInput)
    : canonicalTopologyInput(canonicalInput);
  return JSON.stringify({ purpose, ...input, authRevision: numericInteger(authRevision, 'authRevision', 0, Number.MAX_SAFE_INTEGER, 0) });
}

function clientTimeoutMS(payload) {
  const timeout = Math.min(30000, Math.max(100, numericInteger(payload?.timeout_ms ?? payload?.timeoutMS, 'timeout_ms', 0, Number.MAX_SAFE_INTEGER, 5000)));
  let longest = timeout;
  for (const target of Array.isArray(payload?.targets) ? payload.targets.slice(0, 20) : []) {
    const trace = target?.kind === 'traceroute';
    const fallback = trace ? 5 : 1;
    const count = Number((trace ? target.attempts : target?.samples) ?? fallback);
    const repetitions = Number.isInteger(count) ? Math.min(trace ? 10 : MAX_SAMPLES, Math.max(1, count)) : fallback;
    longest = Math.max(longest, timeout * repetitions);
  }
  return Math.min(315000, longest + 15000);
}

function parseRetryAfter(value, nowMS = Date.now()) {
  if (typeof value !== 'string') return null;
  if (!/^[1-9]\d{0,3}$/.test(value)) return null;
  const seconds = Number(value);
  return seconds <= 3600 && Number.isFinite(nowMS) ? nowMS + seconds * 1000 : null;
}

function normalizedError(kind, code, { status = null, message, retryAt = null, retryable = false } = {}) {
  const normalized = { kind, code, status, message, retryable };
  if (Number.isFinite(retryAt)) normalized.retryAt = retryAt;
  return normalized;
}

function normalizeRequestError(input) {
  const wrapper = input && typeof input === 'object' && input.error ? input : null;
  const error = wrapper ? wrapper.error : input;
  const reason = wrapper?.reason ?? wrapper?.abortReason ?? error?.reason ?? error?.cause;
  if (reason === 'timeout' || error?.name === 'TimeoutError') return normalizedError('timeout', 'timeout', { message: 'The request timed out.', retryable: true });
  if (error?.name === 'AbortError') {
    if (reason === 'timeout') return normalizedError('timeout', 'timeout', { message: 'The request timed out.', retryable: true });
    return normalizedError('cancelled', 'cancelled', { message: 'The request was cancelled.' });
  }
  if (error instanceof TypeError || error?.name === 'TypeError') return normalizedError('network', 'network_error', { message: 'The network request could not be completed.', retryable: true });
  if (error && ERROR_KINDS.includes(error.kind) && typeof error.code === 'string') {
    return normalizedError(error.kind, error.code, {
      status: Number.isInteger(error.status) ? error.status : null,
      message: typeof error.message === 'string' ? error.message.slice(0, SCHEMA_LIMITS.string) : 'The request failed.',
      retryAt: Number.isFinite(error.retryAt) ? error.retryAt : null,
      retryable: Boolean(error.retryable)
    });
  }
  return normalizedError('network', 'network_error', { message: 'The network request could not be completed.', retryable: true });
}

function header(response, name) {
  try { return response?.headers?.get?.(name) ?? null; } catch { return null; }
}

// Inspect raw tokens before JSON.parse loses duplicate keys and decimal precision.
// Syntax is still decided by JSON.parse. Without a root sidecar, the legacy
// duplicate/numeric policy is untouched. Iterative traversal avoids stack growth.
function validateReportJSON(body, strictKeys = false) {
  const tokens = /\s*("(?:[^"\\]|\\[\s\S])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}\[\],:])/gy;
  const stack = [];
  let cursor = 0, containers = 0, hasSidecar = false, duplicate = false, invalidNumber = false;
  while (cursor < body.length) {
    tokens.lastIndex = cursor;
    const match = tokens.exec(body);
    if (!match) break; // Invalid syntax or trailing whitespace: JSON.parse below.
    cursor = tokens.lastIndex;
    const token = match[1], parent = stack.at(-1);
    if (token === '{' || token === '[') {
      if (++containers > SCHEMA_LIMITS.reportContainers) throw schemaError('report', 'aggregate container budget exceeded');
      const sidecar = stack.length === 1 ? parent.key : parent?.sidecar;
      stack.push({ type: token, keys: token === '{' ? new Set() : null, keyExpected: token === '{', key: '', sidecar });
    } else if (token === '}' || token === ']') stack.pop();
    else if (token === ':') { if (parent) parent.keyExpected = false; }
    else if (token === ',') { if (parent?.type === '{') parent.keyExpected = true; }
    else if (parent?.type === '{' && parent.keyExpected && token[0] === '"') {
      const key = JSON.parse(token);
      duplicate ||= parent.keys.has(key);
      parent.keys.add(key); parent.key = key;
      if (stack.length === 1 && ['geo_details', 'dns_records', 'family_comparisons'].includes(key)) hasSidecar = true;
    } else if (parent?.type === '{' && /^-?\d/.test(token)) {
      if (strictKeys && parent.sidecar === 'results' && stack.length === 3 && parent.key === 'latency_ms') {
        invalidNumber ||= !exactCount(token, Number.MAX_SAFE_INTEGER);
      } else if (parent.sidecar === 'geo_details' && stack.length === 2 && ['schema_version', 'total', 'omitted'].includes(parent.key)) {
        invalidNumber ||= !exactCount(token, parent.key === 'schema_version' ? 1 : 6200);
      } else if (parent.sidecar === 'dns_records' || parent.sidecar === 'family_comparisons') {
        if (parent.key === 'result_index') invalidNumber ||= !exactCount(token, SCHEMA_LIMITS.results - 1);
        if (parent.key === 'count') invalidNumber ||= !exactCount(token, 64);
        if (parent.key === 'latency_ms') invalidNumber ||= !exactCount(token, MAX_STAGE_TIMING_MS);
      }
    }
  }
  if ((hasSidecar || strictKeys) && (duplicate || invalidNumber)) throw schemaError('report', 'duplicate decoded key or nonintegral observation');
}

function exactCount(token, maximum) {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (!match) return false;
  const [, sign, whole, fraction = '', exponent = '0'] = match;
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return true; // Includes -0 and all equivalent zero spellings.
  const significant = digits.replace(/0+$/, '');
  const shift = Number(exponent) - fraction.length + digits.length - significant.length;
  if (sign || !Number.isSafeInteger(shift) || shift < 0 || significant.length + shift > String(maximum).length) return false;
  return Number(significant) * 10 ** shift <= maximum;
}

function parseResponse(response, bodyText, nowMS = Date.now()) {
  const status = Number.isInteger(response?.status) ? response.status : 0;
  const ok = typeof response?.ok === 'boolean' ? response.ok : status >= 200 && status < 300;
  const body = typeof bodyText === 'string' ? bodyText : '';
  if (ok) {
    let parsed;
    if (body.trim()) {
      try { validateReportJSON(body); parsed = JSON.parse(body); } catch {
        return { ok: false, error: normalizedError('invalid-response', 'invalid_response', { status, message: 'The server returned malformed JSON.' }) };
      }
    }
    if (parsed === undefined) return { ok: false, error: normalizedError('invalid-response', 'invalid_response', { status, message: 'The server returned an empty response.' }) };
    try { return { ok: true, report: normalizeReport(parsed), error: null }; }
    catch { return { ok: false, error: normalizedError('invalid-response', 'invalid_response', { status, message: 'The server response did not match the expected schema.' }) }; }
  }
  let structured;
  try { structured = parseStrictAPIErrorJSON(body); } catch { structured = null; }
  const definition = structured
    ? API_ERROR_REGISTRY.get(`${status}\u0000${structured.code}`)
    : undefined;
  if (!definition || structured.message !== definition.message) {
    return { ok: false, error: normalizedError('invalid-response', INVALID_SERVER_ERROR.code, {
      status, message: INVALID_SERVER_ERROR.message
    }) };
  }
  const retryAt = definition.retryAfter ? parseRetryAfter(header(response, 'Retry-After'), nowMS) : null;
  return { ok: false, error: normalizedError('http', definition.code, {
    status, message: definition.message, retryAt, retryable: definition.retryable
  }) };
}

function normalizeStringArray(value, path, max = SCHEMA_LIMITS.coverage) {
  return array(value, path, max).map((item, index) => text(item, `${path}[${index}]`));
}

function normalizeCoverageIssue(value, path) {
  const source = object(value, path);
  return {
    code: enumValue(source.code, COVERAGE_CODES, `${path}.code`),
    result_index: integer(source.result_index, `${path}.result_index`, 0, SCHEMA_LIMITS.results - 1),
    kind: enumValue(source.kind, KINDS, `${path}.kind`),
    signal: optionalText(source.signal, `${path}.signal`),
    reason: text(source.reason, `${path}.reason`)
  };
}

function exactFields(value, expected, path) {
  allowedFields(value, expected, [], path);
}

function allowedFields(value, required, optional, path) {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const allowed = new Set([...required, ...optional]);
  for (const key of Reflect.ownKeys(descriptors)) {
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, key).value;
    if (typeof key !== 'string' || !allowed.has(key) || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw schemaError(path, 'expected exact enumerable data fields');
    }
  }
  requireFields(value, required, path);
}

function requireFields(value, required, path) {
  for (const key of required) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw schemaError(`${path}.${key}`, 'required own enumerable data field is missing');
    }
  }
}

function normalizeEnrichment(value, path = 'analysis.coverage.enrichment') {
  const entries = array(value, path, 1);
  const normalized = entries.map((entry, index) => {
    const itemPath = `${path}[${index}]`;
    const source = object(entry, itemPath);
    exactFields(source, ['provider', 'source', 'cache_hits', 'upstream_fetches', 'max_age_ms', 'failures'], itemPath);
    if (source.provider !== 'geoip') throw schemaError(`${itemPath}.provider`, 'unsupported value');
    const cacheHits = integer(source.cache_hits, `${itemPath}.cache_hits`, 0, 6200);
    const upstreamFetches = integer(source.upstream_fetches, `${itemPath}.upstream_fetches`, 0, 6200);
    const failuresSource = array(source.failures, `${itemPath}.failures`, ENRICHMENT_FAILURE_KINDS.length);
    let total = cacheHits + upstreamFetches;
    if (total > 6200) throw schemaError(itemPath, 'lookup count exceeds limit 6200');
    let previous = '';
    const failures = failuresSource.map((entryValue, failureIndex) => {
      const failurePath = `${itemPath}.failures[${failureIndex}]`;
      const failure = object(entryValue, failurePath);
      exactFields(failure, ['kind', 'count', 'retryable'], failurePath);
      if (typeof failure.kind !== 'string' || !Object.hasOwn(ENRICHMENT_FAILURE_RETRYABLE, failure.kind)) throw schemaError(`${failurePath}.kind`, 'unsupported value');
      if (failure.kind <= previous) throw schemaError(`${itemPath}.failures`, 'must contain unique kinds in canonical order');
      previous = failure.kind;
      const count = integer(failure.count, `${failurePath}.count`, 1, 6200);
      const retryable = boolean(failure.retryable, `${failurePath}.retryable`);
      if (retryable !== ENRICHMENT_FAILURE_RETRYABLE[failure.kind]) throw schemaError(`${failurePath}.retryable`, 'contradicts failure kind');
      total += count;
      if (total > 6200) throw schemaError(itemPath, 'lookup count exceeds limit 6200');
      return Object.freeze({ kind: failure.kind, count, retryable });
    });
    const expectedSource = cacheHits > 0
      ? (upstreamFetches > 0 ? 'mixed' : 'cache')
      : (upstreamFetches > 0 ? 'upstream' : 'none');
    const enrichmentSource = enumValue(source.source, ENRICHMENT_SOURCES, `${itemPath}.source`);
    const maxAge = integer(source.max_age_ms, `${itemPath}.max_age_ms`, 0, 86400000);
    if (enrichmentSource === 'disabled') {
      if (total !== 0 || maxAge !== 0) throw schemaError(`${itemPath}.source`, 'disabled lookup has observations');
    } else if (enrichmentSource !== expectedSource) throw schemaError(`${itemPath}.source`, 'contradicts success counts');
    return Object.freeze({
      provider: 'geoip', source: enrichmentSource, cache_hits: cacheHits, upstream_fetches: upstreamFetches,
      max_age_ms: maxAge, failures: Object.freeze(failures)
    });
  });
  return Object.freeze(normalized);
}

function normalizeAnalysis(value) {
  const source = object(value, 'analysis');
  const findings = array(source.findings, 'analysis.findings', SCHEMA_LIMITS.findings).map((entry, index) => {
    const path = `analysis.findings[${index}]`; const item = object(entry, path);
    const code = enumValue(item.code, FINDING_CODES, `${path}.code`);
    const presentation = FINDING_PRESENTATIONS[code];
    return {
      id: text(item.id, `${path}.id`), code,
      severity: enumValue(item.severity, SEVERITIES, `${path}.severity`), category: enumValue(item.category, CATEGORIES, `${path}.category`),
      title: presentation?.title ?? text(item.title, `${path}.title`),
      summary: presentation?.summary ?? text(item.summary, `${path}.summary`),
      confidence: enumValue(item.confidence, CONFIDENCES, `${path}.confidence`),
      evidence_ids: normalizeStringArray(item.evidence_ids, `${path}.evidence_ids`, SCHEMA_LIMITS.evidence),
      action_ids: normalizeStringArray(item.action_ids, `${path}.action_ids`, SCHEMA_LIMITS.actions)
    };
  });
  const evidence = array(source.evidence, 'analysis.evidence', SCHEMA_LIMITS.evidence).map((entry, index) => {
    const path = `analysis.evidence[${index}]`; const item = object(entry, path);
    const normalized = {
      id: text(item.id, `${path}.id`), result_index: integer(item.result_index, `${path}.result_index`, 0, SCHEMA_LIMITS.results - 1),
      kind: enumValue(item.kind, KINDS, `${path}.kind`), address: text(item.address, `${path}.address`, { required: false }),
      signal: text(item.signal, `${path}.signal`), observed: text(item.observed, `${path}.observed`, { required: false }),
      expected: optionalText(item.expected, `${path}.expected`), provenance: enumValue(item.provenance, PROVENANCES, `${path}.provenance`)
    };
    if (item.attempt !== undefined) normalized.attempt = integer(item.attempt, `${path}.attempt`, 1, 10);
    return normalized;
  });
  const actions = array(source.actions, 'analysis.actions', SCHEMA_LIMITS.actions).map((entry, index) => {
    const path = `analysis.actions[${index}]`; const item = object(entry, path);
    return { id: text(item.id, `${path}.id`), title: text(item.title, `${path}.title`), step: text(item.step, `${path}.step`), expected_result: text(item.expected_result, `${path}.expected_result`), escalation_condition: text(item.escalation_condition, `${path}.escalation_condition`) };
  });
  const coverageSource = object(source.coverage, 'analysis.coverage');
  const normalizeIssues = (name) => array(coverageSource[name], `analysis.coverage.${name}`, SCHEMA_LIMITS.coverage).map((entry, index) => normalizeCoverageIssue(entry, `analysis.coverage.${name}[${index}]`));
  const normalized = {
    verdict: enumValue(source.verdict, VERDICTS, 'analysis.verdict'), findings, evidence, actions,
    coverage: {
      available: normalizeStringArray(coverageSource.available, 'analysis.coverage.available'),
      missing: normalizeStringArray(coverageSource.missing, 'analysis.coverage.missing'),
      enrichment: coverageSource.enrichment === undefined
        ? Object.freeze([])
        : normalizeEnrichment(coverageSource.enrichment),
      provider_failures: normalizeIssues('provider_failures'), limitations: normalizeIssues('limitations')
    }
  };
  if (normalized.verdict === 'attention' && normalized.findings.length === 0) throw schemaError('analysis.findings', 'attention verdict requires a finding');
  for (const [items, path] of [[findings, 'analysis.findings'], [evidence, 'analysis.evidence'], [actions, 'analysis.actions']]) {
    if (new Set(items.map(item => item.id)).size !== items.length) throw schemaError(path, 'ids must be unique');
  }
  const evidenceIDs = new Set(evidence.map(item => item.id));
  const actionIDs = new Set(actions.map(item => item.id));
  for (const finding of findings) {
    if (finding.evidence_ids.some(id => !evidenceIDs.has(id)) || finding.action_ids.some(id => !actionIDs.has(id))) throw schemaError('analysis.findings', 'references unknown evidence or action');
  }
  return normalized;
}

function normalizeTopology(value, path = 'topology') {
  const source = object(value, path);
  const nodes = array(source.nodes, `${path}.nodes`, SCHEMA_LIMITS.topologyNodes).map((entry, index) => {
    const itemPath = `${path}.nodes[${index}]`; const item = object(entry, itemPath);
    const normalized = {
      id: text(item.id, `${itemPath}.id`), hop: integer(item.hop, `${itemPath}.hop`, 0, 255),
      address: optionalText(item.address, `${itemPath}.address`), latency_ms: finite(item.latency_ms ?? 0, `${itemPath}.latency_ms`),
      status: enumValue(item.status, TOPOLOGY_STATUSES, `${itemPath}.status`), public_ip: item.public_ip === undefined ? false : boolean(item.public_ip, `${itemPath}.public_ip`)
    };
    if (item.geolocation !== undefined && item.geolocation !== null) {
      const geo = object(item.geolocation, `${itemPath}.geolocation`);
      normalized.geolocation = {
        city: optionalText(geo.city, `${itemPath}.geolocation.city`), region: optionalText(geo.region, `${itemPath}.geolocation.region`),
        country: optionalText(geo.country, `${itemPath}.geolocation.country`), country_code: optionalText(geo.country_code, `${itemPath}.geolocation.country_code`),
        latitude: finite(geo.latitude, `${itemPath}.geolocation.latitude`, -90, 90), longitude: finite(geo.longitude, `${itemPath}.geolocation.longitude`, -180, 180)
      };
    }
    if (item.asn !== undefined && item.asn !== null) {
      const asn = object(item.asn, `${itemPath}.asn`);
      normalized.asn = { number: integer(asn.number ?? 0, `${itemPath}.asn.number`, 0, 4294967295), organization: optionalText(asn.organization, `${itemPath}.asn.organization`) };
    }
    return normalized;
  });
  const nodeIDs = new Set();
  for (const node of nodes) {
    if (nodeIDs.has(node.id)) throw schemaError(`${path}.nodes`, 'node ids must be unique');
    nodeIDs.add(node.id);
  }
  const links = array(source.links, `${path}.links`, SCHEMA_LIMITS.topologyLinks).map((entry, index) => {
    const itemPath = `${path}.links[${index}]`; const item = object(entry, itemPath);
    allowedFields(item, ['from', 'to', 'status'], ['latency_delta_ms'], itemPath);
    const normalized = {
      from: text(item.from, `${itemPath}.from`), to: text(item.to, `${itemPath}.to`),
      status: enumValue(item.status, TOPOLOGY_STATUSES, `${itemPath}.status`)
    };
    if (Object.hasOwn(item, 'latency_delta_ms')) {
      normalized.latency_delta_ms = finite(ownValue(item, 'latency_delta_ms'), `${itemPath}.latency_delta_ms`, 0, 30000);
    }
    if (!nodeIDs.has(normalized.from) || !nodeIDs.has(normalized.to)) throw schemaError(itemPath, 'link references an unknown node');
    return normalized;
  });
  return { reached: boolean(source.reached, `${path}.reached`), nodes, links };
}

function normalizeCompactCount(value, path, max = SCHEMA_LIMITS.reportTopologyLinks) {
  const source = object(value, path);
  exactFields(source, ['total', 'displayed', 'omitted'], path);
  const normalized = {
    total: integer(source.total, `${path}.total`, 0, max),
    displayed: integer(source.displayed, `${path}.displayed`, 0, max),
    omitted: integer(source.omitted, `${path}.omitted`, 0, max)
  };
  if (normalized.total !== normalized.displayed + normalized.omitted) throw schemaError(path, 'total must equal displayed plus omitted');
  return normalized;
}

function normalizeCompactRouteCount(value, path) {
  const source = object(value, path);
  exactFields(source, ['total', 'displayed', 'complete', 'partial', 'omitted'], path);
  const normalized = {
    total: integer(source.total, `${path}.total`, 0, COMPACT_MAX_ROUTES),
    displayed: integer(source.displayed, `${path}.displayed`, 0, COMPACT_MAX_ROUTES),
    complete: integer(source.complete, `${path}.complete`, 0, COMPACT_MAX_ROUTES),
    partial: integer(source.partial, `${path}.partial`, 0, COMPACT_MAX_ROUTES),
    omitted: integer(source.omitted, `${path}.omitted`, 0, COMPACT_MAX_ROUTES)
  };
  if (normalized.total !== normalized.displayed + normalized.omitted || normalized.displayed !== normalized.complete + normalized.partial) {
    throw schemaError(path, 'route counts do not agree');
  }
  return normalized;
}

function ownValue(value, key) {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function setOwnValue(value, key, fieldValue) {
  Object.defineProperty(value, key, { value: fieldValue, enumerable: true, configurable: true, writable: true });
}

function goJSONStringBytes(value, path, maxUTF8 = COMPACT_LIMITS.maxGeoBundleBytes) {
  let encoded = 2;
  let utf8 = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (low < 0xdc00 || low > 0xdfff) throw schemaError(path, 'malformed UTF-16 surrogate');
      encoded += 4;
      utf8 += 4;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw schemaError(path, 'malformed UTF-16 surrogate');
    } else {
      utf8 += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : 3;
      if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) encoded += 2;
      else if (code < 0x20 || code === 0x3c || code === 0x3e || code === 0x26 || code === 0x2028 || code === 0x2029) encoded += 6;
      else encoded += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : 3;
    }
    if (utf8 > maxUTF8) throw schemaError(path, 'Geo string exceeds byte limit');
  }
  return encoded;
}

function goJSONNumberBytes(value) {
  return (Object.is(value, -0) ? '-0' : String(value)).length;
}

function compactGeoBundleBytes(hasGeo, city, region, country, countryCode, latitude, longitude, hasASN, asnNumber, organization, path) {
  let bytes = 0;
  if (hasGeo) {
    bytes += ',"geolocation":{'.length;
    let first = true;
    for (const [key, value, fieldPath] of [
      ['city', city, `${path}.geolocation.city`],
      ['region', region, `${path}.geolocation.region`],
      ['country', country, `${path}.geolocation.country`],
      ['country_code', countryCode, `${path}.geolocation.country_code`]
    ]) {
      if (value === '') continue;
      bytes += (first ? 0 : 1) + key.length + 3 + goJSONStringBytes(value, fieldPath);
      first = false;
    }
    bytes += (first ? 0 : 1) + 'latitude'.length + 3 + goJSONNumberBytes(latitude);
    bytes += 1 + 'longitude'.length + 3 + goJSONNumberBytes(longitude) + 1;
  }
  if (hasASN) {
    bytes += ',"asn":{'.length;
    let first = true;
    if (asnNumber !== 0) {
      bytes += 'number'.length + 3 + goJSONNumberBytes(asnNumber);
      first = false;
    }
    if (organization !== '') {
      bytes += (first ? 0 : 1) + 'organization'.length + 3 + goJSONStringBytes(organization, `${path}.asn.organization`);
    }
    bytes++;
  }
  return bytes;
}

function normalizeCompactTopology(value, path = 'compact_topology', reportResults = null) {
  const source = object(value, path);
  allowedFields(source,
    ['schema', 'selection', 'limits', 'nodes', 'links', 'routes', 'stats', 'result_stats', 'geo', 'truncated'],
    ['truncation_reasons'], path);
  if (source.schema !== 'compact-v1') throw schemaError(`${path}.schema`, 'unsupported value');
  if (source.selection !== 'fair-complete-prefix-v1') throw schemaError(`${path}.selection`, 'unsupported value');

  const limitSource = object(source.limits, `${path}.limits`);
  exactFields(limitSource, ['nodes', 'links', 'max_response_bytes_exclusive', 'max_geo_bundle_bytes'], `${path}.limits`);
  const limits = {
    nodes: integer(limitSource.nodes, `${path}.limits.nodes`, 0, COMPACT_LIMITS.nodes),
    links: integer(limitSource.links, `${path}.limits.links`, 0, COMPACT_LIMITS.links),
    max_response_bytes_exclusive: integer(limitSource.max_response_bytes_exclusive, `${path}.limits.max_response_bytes_exclusive`, 1, COMPACT_LIMITS.maxResponseBytesExclusive),
    max_geo_bundle_bytes: integer(limitSource.max_geo_bundle_bytes, `${path}.limits.max_geo_bundle_bytes`, 1, COMPACT_LIMITS.maxGeoBundleBytes)
  };
  if (limits.nodes !== COMPACT_LIMITS.nodes || limits.links !== COMPACT_LIMITS.links ||
      limits.max_response_bytes_exclusive !== COMPACT_LIMITS.maxResponseBytesExclusive || limits.max_geo_bundle_bytes !== COMPACT_LIMITS.maxGeoBundleBytes) {
    throw schemaError(`${path}.limits`, 'unsupported compact-v1 limits');
  }

  const nodes = array(source.nodes, `${path}.nodes`, COMPACT_LIMITS.nodes).map((entry, index) => {
    const itemPath = `${path}.nodes[${index}]`;
    const item = object(entry, itemPath);
    allowedFields(item, ['id', 'kind', 'status', 'hop_min', 'hop_max', 'observations'],
      ['address', 'latency_ms_avg', 'public_ip', 'geolocation', 'asn'], itemPath);
    const normalized = {
      id: text(item.id, `${itemPath}.id`),
      kind: enumValue(item.kind, COMPACT_NODE_KINDS, `${itemPath}.kind`),
      status: enumValue(item.status, TOPOLOGY_STATUSES, `${itemPath}.status`),
      hop_min: integer(item.hop_min, `${itemPath}.hop_min`, 0, 255),
      hop_max: integer(item.hop_max, `${itemPath}.hop_max`, 0, 255),
      observations: integer(item.observations, `${itemPath}.observations`, 1, SCHEMA_LIMITS.reportTopologyNodes)
    };
    if (Object.hasOwn(item, 'address')) setOwnValue(normalized, 'address', text(ownValue(item, 'address'), `${itemPath}.address`));
    const hasPublicIP = Object.hasOwn(item, 'public_ip');
    if (hasPublicIP) {
      if (boolean(ownValue(item, 'public_ip'), `${itemPath}.public_ip`) !== true) throw schemaError(`${itemPath}.public_ip`, 'present value must be true');
      setOwnValue(normalized, 'public_ip', true);
    }
    if (normalized.hop_min > normalized.hop_max) throw schemaError(itemPath, 'hop_min exceeds hop_max');
    const hasLatency = Object.hasOwn(item, 'latency_ms_avg');
    if (hasLatency) {
      const latency = finite(ownValue(item, 'latency_ms_avg'), `${itemPath}.latency_ms_avg`, 0, Number.MAX_SAFE_INTEGER);
      setOwnValue(normalized, 'latency_ms_avg', latency);
    }
    const geolocationValue = ownValue(item, 'geolocation');
    const asnValue = ownValue(item, 'asn');
    const hasGeo = Object.hasOwn(item, 'geolocation');
    const hasASN = Object.hasOwn(item, 'asn');
    if ((hasGeo || hasASN) && ownValue(normalized, 'public_ip') !== true) throw schemaError(itemPath, 'Geo bundle requires public_ip true');
    let city = '';
    let region = '';
    let country = '';
    let countryCode = '';
    let latitude = 0;
    let longitude = 0;
    let asnNumber = 0;
    let organization = '';
    if (hasGeo) {
      const geo = object(geolocationValue, `${itemPath}.geolocation`);
      allowedFields(geo, ['latitude', 'longitude'], ['city', 'region', 'country', 'country_code'], `${itemPath}.geolocation`);
      city = Object.hasOwn(geo, 'city') ? text(ownValue(geo, 'city'), `${itemPath}.geolocation.city`) : '';
      region = Object.hasOwn(geo, 'region') ? text(ownValue(geo, 'region'), `${itemPath}.geolocation.region`) : '';
      country = Object.hasOwn(geo, 'country') ? text(ownValue(geo, 'country'), `${itemPath}.geolocation.country`) : '';
      countryCode = Object.hasOwn(geo, 'country_code') ? text(ownValue(geo, 'country_code'), `${itemPath}.geolocation.country_code`) : '';
      latitude = finite(ownValue(geo, 'latitude'), `${itemPath}.geolocation.latitude`, -90, 90);
      longitude = finite(ownValue(geo, 'longitude'), `${itemPath}.geolocation.longitude`, -180, 180);
      const normalizedGeo = { latitude, longitude };
      if (Object.hasOwn(geo, 'city')) setOwnValue(normalizedGeo, 'city', city);
      if (Object.hasOwn(geo, 'region')) setOwnValue(normalizedGeo, 'region', region);
      if (Object.hasOwn(geo, 'country')) setOwnValue(normalizedGeo, 'country', country);
      if (Object.hasOwn(geo, 'country_code')) setOwnValue(normalizedGeo, 'country_code', countryCode);
      setOwnValue(normalized, 'geolocation', normalizedGeo);
    }
    if (hasASN) {
      const asn = object(asnValue, `${itemPath}.asn`);
      allowedFields(asn, [], ['number', 'organization'], `${itemPath}.asn`);
      asnNumber = Object.hasOwn(asn, 'number') ? integer(ownValue(asn, 'number'), `${itemPath}.asn.number`, 1, 4294967295) : 0;
      organization = Object.hasOwn(asn, 'organization') ? text(ownValue(asn, 'organization'), `${itemPath}.asn.organization`) : '';
      if (asnNumber === 0 && organization === '') throw schemaError(`${itemPath}.asn`, 'empty ASN is not canonical');
      const normalizedASN = {};
      if (Object.hasOwn(asn, 'number')) setOwnValue(normalizedASN, 'number', asnNumber);
      if (Object.hasOwn(asn, 'organization')) setOwnValue(normalizedASN, 'organization', organization);
      setOwnValue(normalized, 'asn', normalizedASN);
    }
    if (compactGeoBundleBytes(
      hasGeo, city, region, country, countryCode, latitude, longitude,
      hasASN, asnNumber, organization, itemPath
    ) > limits.max_geo_bundle_bytes) {
      throw schemaError(itemPath, 'Geo bundle exceeds byte limit');
    }
    return normalized;
  });
  const nodeIDs = new Set(nodes.map(node => node.id));
  if (nodeIDs.size !== nodes.length) throw schemaError(`${path}.nodes`, 'node ids must be unique');

  const links = array(source.links, `${path}.links`, COMPACT_LIMITS.links).map((entry, index) => {
    const itemPath = `${path}.links[${index}]`;
    const item = object(entry, itemPath);
    exactFields(item, ['from', 'to', 'status', 'observations'], itemPath);
    const normalized = {
      from: text(item.from, `${itemPath}.from`), to: text(item.to, `${itemPath}.to`),
      status: enumValue(item.status, TOPOLOGY_STATUSES, `${itemPath}.status`),
      observations: integer(item.observations, `${itemPath}.observations`, 1, SCHEMA_LIMITS.reportTopologyLinks)
    };
    if (!nodeIDs.has(normalized.from) || !nodeIDs.has(normalized.to)) throw schemaError(itemPath, 'link references an unknown node');
    if (normalized.from === normalized.to) throw schemaError(itemPath, 'self links are not supported');
    return normalized;
  });
  const linkKeys = new Set();
  for (const link of links) {
    const key = `${link.from}\u0000${link.to}`;
    if (linkKeys.has(key)) throw schemaError(`${path}.links`, 'directed links must be unique');
    linkKeys.add(key);
  }

  const routeObservationCounts = [];
  const routes = array(source.routes, `${path}.routes`, COMPACT_MAX_ROUTES).map((entry, index) => {
    const itemPath = `${path}.routes[${index}]`;
    const item = object(entry, itemPath);
    exactFields(item, ['result_index', 'attempt', 'status', 'reached', 'complete', 'node_ids'], itemPath);
    const rawNodeIDs = array(item.node_ids, `${itemPath}.node_ids`, 32).map((id, nodeIndex) => text(id, `${itemPath}.node_ids[${nodeIndex}]`));
    if (rawNodeIDs.length === 0 || rawNodeIDs.some(id => !nodeIDs.has(id))) throw schemaError(itemPath, 'route references an unknown node');
    if (rawNodeIDs.some((id, nodeIndex) => nodeIndex > 0 && id === rawNodeIDs[nodeIndex - 1])) {
      throw schemaError(`${itemPath}.node_ids`, 'consecutive node IDs must differ');
    }
    for (let nodeIndex = 1; nodeIndex < rawNodeIDs.length; nodeIndex++) {
      if (!linkKeys.has(`${rawNodeIDs[nodeIndex - 1]}\u0000${rawNodeIDs[nodeIndex]}`)) throw schemaError(itemPath, 'route edge has no matching directed link');
    }
    const result_index = integer(item.result_index, `${itemPath}.result_index`, 0, SCHEMA_LIMITS.results - 1);
    if (reportResults && (!reportResults[result_index] || reportResults[result_index].kind !== 'traceroute')) {
      throw schemaError(`${itemPath}.result_index`, 'route requires a traceroute result');
    }
    const attempt = integer(item.attempt, `${itemPath}.attempt`, 1, 10);
    if (reportResults) validateResultAttemptReference(reportResults[result_index], attempt, `${itemPath}.attempt`);
    const status = enumValue(item.status, STATUSES, `${itemPath}.status`);
    const reached = boolean(item.reached, `${itemPath}.reached`);
    if (reached !== (status !== 'unreachable')) throw schemaError(itemPath, 'reached contradicts status');
    // Legacy inventories without execution counters only verify references:
    // they can contain duplicate attempt numbers. With recorded failures,
    // evidence may reference a failed attempt but a route must be completed.
    const details = reportResults?.[result_index]?.details;
    if (details?.attempts_execution_failed > 0 && details.attempts &&
        !details.attempts.some(a => a.attempt === attempt && !a.error_code && a.status === status)) {
      throw schemaError(itemPath, 'route requires a matching completed attempt');
    }
    routeObservationCounts.push({ result_index, nodes: rawNodeIDs.length, links: Math.max(0, rawNodeIDs.length - 1) });
    return {
      result_index,
      attempt,
      status,
      reached, complete: boolean(item.complete, `${itemPath}.complete`), node_ids: rawNodeIDs
    };
  });

  const statsSource = object(source.stats, `${path}.stats`);
  exactFields(statsSource, ['nodes', 'links', 'routes', 'node_observations', 'link_observations'], `${path}.stats`);
  const stats = {
    nodes: normalizeCompactCount(statsSource.nodes, `${path}.stats.nodes`, SCHEMA_LIMITS.reportTopologyNodes),
    links: normalizeCompactCount(statsSource.links, `${path}.stats.links`, SCHEMA_LIMITS.reportTopologyLinks),
    routes: normalizeCompactRouteCount(statsSource.routes, `${path}.stats.routes`),
    node_observations: normalizeCompactCount(statsSource.node_observations, `${path}.stats.node_observations`, SCHEMA_LIMITS.reportTopologyNodes),
    link_observations: normalizeCompactCount(statsSource.link_observations, `${path}.stats.link_observations`, SCHEMA_LIMITS.reportTopologyLinks)
  };
  if (stats.nodes.displayed !== nodes.length || stats.links.displayed !== links.length || stats.routes.displayed !== routes.length ||
      stats.routes.complete !== routes.filter(route => route.complete).length || stats.routes.partial !== routes.filter(route => !route.complete).length ||
      stats.link_observations.displayed !== links.reduce((sum, link) => sum + link.observations, 0)) {
    throw schemaError(`${path}.stats`, 'displayed counts do not match compact arrays');
  }

  const result_stats = array(source.result_stats, `${path}.result_stats`, SCHEMA_LIMITS.results).map((entry, index) => {
    const itemPath = `${path}.result_stats[${index}]`; const item = object(entry, itemPath);
    exactFields(item, ['result_index', 'routes', 'node_observations', 'link_observations'], itemPath);
    return {
      result_index: integer(item.result_index, `${itemPath}.result_index`, 0, SCHEMA_LIMITS.results - 1),
      routes: normalizeCompactRouteCount(item.routes, `${itemPath}.routes`),
      node_observations: normalizeCompactCount(item.node_observations, `${itemPath}.node_observations`, SCHEMA_LIMITS.reportTopologyNodes),
      link_observations: normalizeCompactCount(item.link_observations, `${itemPath}.link_observations`, SCHEMA_LIMITS.reportTopologyLinks)
    };
  });
  if (new Set(result_stats.map(item => item.result_index)).size !== result_stats.length) throw schemaError(`${path}.result_stats`, 'result indexes must be unique');
  if (reportResults) {
    for (const item of result_stats) {
      const result = reportResults[item.result_index];
      if (!result) throw schemaError(`${path}.result_stats`, 'references unknown result');
      if (result.kind !== 'traceroute' && [
        ...Object.values(item.routes),
        ...Object.values(item.node_observations),
        ...Object.values(item.link_observations)
      ].some(count => count !== 0)) {
        throw schemaError(`${path}.result_stats`, 'non-traceroute counts must be zero');
      }
    }
  }
  const sum = (field, subfield) => result_stats.reduce((total, item) => total + item[field][subfield], 0);
  for (const field of ['routes', 'node_observations', 'link_observations']) {
    for (const subfield of field === 'routes' ? ['total', 'displayed', 'complete', 'partial', 'omitted'] : ['total', 'displayed', 'omitted']) {
      if (sum(field, subfield) !== stats[field][subfield]) throw schemaError(`${path}.result_stats`, 'per-result counts do not match global stats');
    }
  }
  const routeCounts = new Map();
  for (const route of routes) {
    const counts = routeCounts.get(route.result_index) ?? { displayed: 0, complete: 0, partial: 0, reached: 0 };
    counts.displayed++;
    if (route.reached) counts.reached++;
    counts[route.complete ? 'complete' : 'partial']++;
    routeCounts.set(route.result_index, counts);
  }
  for (const item of result_stats) {
    const counts = routeCounts.get(item.result_index) ?? { displayed: 0, complete: 0, partial: 0, reached: 0 };
    if (item.routes.displayed !== counts.displayed || item.routes.complete !== counts.complete || item.routes.partial !== counts.partial) {
      throw schemaError(`${path}.result_stats`, 'displayed routes do not match route array');
    }
    const details = reportResults?.[item.result_index]?.details;
    // Compact reports omit the attempt inventory. Failed executions consume
    // attempt numbers but cannot contribute routes, including omitted routes.
    if (details?.attempts_execution_failed > 0) {
      const { attempts_total: total, attempts_execution_failed: failed, attempts_reached: reached, attempts_unreached: unreached } = details;
      if ((total !== undefined && item.routes.total > total - failed) ||
          (reached !== undefined && counts.reached > reached) ||
          (unreached !== undefined && counts.displayed - counts.reached > unreached)) {
        throw schemaError(`${path}.result_stats`, 'routes exceed completed trace attempts');
      }
    }
    const observations = routeObservationCounts.filter(route => route.result_index === item.result_index);
    const displayedNodes = observations.reduce((total, route) => total + route.nodes, 0);
    const displayedLinks = observations.reduce((total, route) => total + route.links, 0);
    if (item.node_observations.displayed !== displayedNodes || item.link_observations.displayed !== displayedLinks) {
      throw schemaError(`${path}.result_stats`, 'displayed observations do not match route prefixes');
    }
  }

  const geoSource = object(source.geo, `${path}.geo`);
  exactFields(geoSource, ['eligible', 'available', 'included', 'omitted', 'unavailable'], `${path}.geo`);
  const geo = {
    eligible: integer(geoSource.eligible, `${path}.geo.eligible`, 0, COMPACT_LIMITS.nodes),
    available: integer(geoSource.available, `${path}.geo.available`, 0, COMPACT_LIMITS.nodes),
    included: integer(geoSource.included, `${path}.geo.included`, 0, COMPACT_LIMITS.nodes),
    omitted: integer(geoSource.omitted, `${path}.geo.omitted`, 0, COMPACT_LIMITS.nodes),
    unavailable: integer(geoSource.unavailable, `${path}.geo.unavailable`, 0, COMPACT_LIMITS.nodes)
  };
  const eligible = nodes.filter(node => ownValue(node, 'public_ip') === true).length;
  const included = nodes.filter(node => ownValue(node, 'public_ip') === true &&
    (Object.hasOwn(node, 'geolocation') || Object.hasOwn(node, 'asn'))).length;
  if (geo.eligible !== eligible || geo.eligible !== geo.available + geo.unavailable || geo.available !== geo.included + geo.omitted || geo.included !== included) {
    throw schemaError(`${path}.geo`, 'Geo counts do not match nodes');
  }

  const hasReasons = Object.hasOwn(source, 'truncation_reasons');
  const reasons = (hasReasons ? array(ownValue(source, 'truncation_reasons'), `${path}.truncation_reasons`, COMPACT_TRUNCATION_REASONS.length) : [])
    .map((reason, index) => enumValue(reason, new Set(COMPACT_TRUNCATION_REASONS), `${path}.truncation_reasons[${index}]`));
  if (hasReasons && reasons.length === 0) throw schemaError(`${path}.truncation_reasons`, 'present array must not be empty');
  if (new Set(reasons).size !== reasons.length || reasons.some((reason, index) => index > 0 && COMPACT_TRUNCATION_REASONS.indexOf(reason) <= COMPACT_TRUNCATION_REASONS.indexOf(reasons[index - 1]))) {
    throw schemaError(`${path}.truncation_reasons`, 'reasons must be unique and in fixed order');
  }
  const truncated = boolean(source.truncated, `${path}.truncated`);
  if (truncated !== (reasons.length > 0)) throw schemaError(`${path}.truncated`, 'does not match truncation reasons');
  const normalized = { schema: 'compact-v1', selection: 'fair-complete-prefix-v1', limits, nodes, links, routes, stats, result_stats, geo, truncated };
  if (hasReasons) setOwnValue(normalized, 'truncation_reasons', reasons);
  return normalized;
}

function normalizedTopologyStatus(topology) {
  if (!topology.reached) return 'unreachable';
  return topology.nodes.some(node => node.status === 'unknown' || node.status === 'degraded') ? 'degraded' : 'healthy';
}

function normalizeTraceAttempt(value, path) {
  const source = object(value, path);
  const normalized = {
    attempt: integer(source.attempt, `${path}.attempt`, 1, 10),
    status: enumValue(source.status, STATUSES, `${path}.status`),
    error_code: optionalText(source.error_code, `${path}.error_code`, { max: SCHEMA_LIMITS.errorCode }),
    message: optionalText(source.message, `${path}.message`)
  };
  if (normalized.error_code && !['timeout', 'cancelled', 'traceroute_failed'].includes(normalized.error_code)) throw schemaError(`${path}.error_code`, 'unsupported trace error');
  if (source.topology !== undefined && source.topology !== null) normalized.topology = normalizeTopology(source.topology, `${path}.topology`);
  if (normalized.error_code && normalized.status !== 'unreachable') throw schemaError(path, 'trace error contradicts status');
  if (!normalized.error_code && (!normalized.topology || normalized.status !== normalizedTopologyStatus(normalized.topology))) throw schemaError(path, 'trace status contradicts topology');
  return normalized;
}

function normalizeDetails(value, path, depth = 0) {
  const source = object(value, path);
  const keys = Object.keys(source);
  if (keys.length > SCHEMA_LIMITS.detailKeys) throw schemaError(path, 'too many keys');
  const result = {};
  for (const key of keys) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
    if (key.length > 128) throw schemaError(path, 'key too long');
    if (key === 'topology') result[key] = normalizeTopology(source[key], `${path}.topology`);
    else if (depth === 0 && key === 'attempts') result[key] = array(source[key], `${path}.attempts`, 10).map((entry, index) => normalizeTraceAttempt(entry, `${path}.attempts[${index}]`));
    else result[key] = normalizeJSON(source[key], `${path}.${key}`, depth + 1);
  }
  return result;
}

function validateResultAttemptReference(result, attempt, path) {
  if (!result || result.kind !== 'traceroute') {
    throw schemaError(path, 'attempt requires a traceroute result');
  }
  const details = result.details;
  if (details && Object.hasOwn(details, 'attempts')) {
    if (!details.attempts.some(item => item.attempt === attempt)) {
      throw schemaError(path, 'attempt is absent from the result attempt inventory');
    }
    return;
  }
  const attemptsTotal = details && Object.hasOwn(details, 'attempts_total')
    ? ownValue(details, 'attempts_total')
    : undefined;
  if (!Number.isSafeInteger(attemptsTotal) || attemptsTotal < 1 || attemptsTotal > 10 || attempt > attemptsTotal) {
    throw schemaError(path, 'attempt cannot be verified against the result');
  }
}

function normalizeJSON(value, path, depth) {
  if (depth > SCHEMA_LIMITS.detailDepth) throw schemaError(path, 'nested too deeply');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') return text(value, path, { required: false });
  if (typeof value === 'number') return finite(value, path, -Number.MAX_VALUE);
  if (Array.isArray(value)) return array(value, path, SCHEMA_LIMITS.detailArray).map((entry, index) => normalizeJSON(entry, `${path}[${index}]`, depth + 1));
  return normalizeDetails(value, path, depth);
}

function normalizeExactResultDetails(source, path, required, optional = {}) {
  const details = object(ownValue(source, 'details'), `${path}.details`);
  allowedFields(details, Object.keys(required), Object.keys(optional), `${path}.details`);
  const normalized = {};
  for (const [key, validator] of Object.entries(required)) {
    if (!Object.hasOwn(details, key)) throw schemaError(`${path}.details.${key}`, 'required field is missing');
    normalized[key] = validator(ownValue(details, key), `${path}.details.${key}`);
  }
  for (const [key, validator] of Object.entries(optional)) {
    if (Object.hasOwn(details, key)) normalized[key] = validator(ownValue(details, key), `${path}.details.${key}`);
  }
  return normalized;
}

function nonEmptyResultText(value, path) {
  const normalized = text(value, path);
  if (normalized.trim().length === 0) throw schemaError(path, 'must not be blank');
  return normalized;
}

const HTTP_RESULT_DETAIL_VALIDATORS = Object.freeze({
  certificate_expires_at: (value, path) => utcTimestamp(value, path),
  certificate_subject: (value, path) => text(value, path, { required: false }),
  cipher_suite: (value, path) => text(value, path, { required: false }),
  content_type: (value, path) => text(value, path, { required: false }),
  expected_status: (value, path) => integer(value, path),
  protocol: (value, path) => text(value, path, { required: false }),
  status_code: (value, path) => integer(value, path),
  tls_version: nonEmptyResultText
});

const TRACE_COUNTERS = Object.freeze({
  attempts_cancelled: (value, path) => integer(value, path, 0, 10),
  attempts_execution_failed: (value, path) => integer(value, path, 0, 10),
  attempts_failed: (value, path) => integer(value, path, 0, 10),
  attempts_reached: (value, path) => integer(value, path, 0, 10),
  attempts_timed_out: (value, path) => integer(value, path, 0, 10),
  attempts_total: (value, path) => integer(value, path, 0, 10),
  attempts_unreached: (value, path) => integer(value, path, 0, 10),
});
const TRACE_OBSERVATIONS = Object.freeze({
  attempts: (value, path) => array(value, path, 10).map((entry, index) => normalizeTraceAttempt(entry, `${path}[${index}]`)),
  geoip_enrichment: (value, path) => normalizeEnrichment([value], path)[0],
  geoip_provider_failures: (value, path) => integer(value, path),
  topology: (value, path) => normalizeTopology(value, path)
});

// Closed aggregate blocks travel as whole objects on the wire. The client reads
// a block whole or refuses it: a block that drifts from its registered key set
// is a coverage limitation at the producer, so a partial aggregate is never read.
// The phase block is the single exception, because a phase that never happened
// has no duration the producer could report.
const STAGE_TIMING_KEYS = new Set(['dns_ms', 'connect_ms', 'tls_ms', 'ttfb_ms']);
const SAMPLE_STATS_KEYS = new Set(['count', 'successes', 'failures', 'success_rate', 'p50_ms', 'p95_ms', 'jitter_ms', 'latency_distribution_available']);
const COMPARISON_KEYS = new Set(['comparable', 'match', 'only_system', 'only_reference', 'gap_side']);
const COMPARISON_GAP_SIDES = new Set(['system', 'reference']);
const MAX_STAGE_TIMING_MS = 301000; // MaxRequestBudget: MaxTimeout * MaxTraceAttempts + RequestBudgetGrace
const MAX_SAMPLES = 10;
const MAX_COMPARISON_VALUES = 64;

// These bounds are the producer's limits, restated for the parser. The parity gate
// (backend/diagnostic/client_limits_parity_test.go) fails if a client constant drifts
// from the producer constant, so nothing here may be a free-floating literal.
export const AGGREGATE_LIMITS = Object.freeze({
  stageTimingMS: MAX_STAGE_TIMING_MS,
  samples: MAX_SAMPLES,
  comparisonValues: MAX_COMPARISON_VALUES
});

function stageTimingBlock(value, path) {
  const block = object(value, path);
  const keys = Object.keys(block).sort();
  if (keys.length === 0) throw schemaError(path, 'closed block is empty');
  const normalized = {};
  for (const key of keys) {
    if (!STAGE_TIMING_KEYS.has(key)) throw schemaError(`${path}.${key}`, 'unexpected closed block key');
    normalized[key] = integer(block[key], `${path}.${key}`, 0, MAX_STAGE_TIMING_MS);
  }
  return normalized;
}

function sampleStatsBlock(value, path) {
  const block = object(value, path);
  allowedFields(block, [...SAMPLE_STATS_KEYS], [], path);
  const count = integer(block.count, `${path}.count`, 1, MAX_SAMPLES);
  const successes = integer(block.successes, `${path}.successes`, 0, MAX_SAMPLES);
  const failures = integer(block.failures, `${path}.failures`, 0, MAX_SAMPLES);
  const rate = integer(block.success_rate, `${path}.success_rate`, 0, 100);
  const p50 = integer(block.p50_ms, `${path}.p50_ms`);
  const p95 = integer(block.p95_ms, `${path}.p95_ms`);
  const jitter = integer(block.jitter_ms, `${path}.jitter_ms`);
  const available = boolean(block.latency_distribution_available, `${path}.latency_distribution_available`);
  if (successes + failures !== count) throw schemaError(path, 'sample counts do not add up');
  if (rate !== Math.round((successes * 100) / count)) throw schemaError(`${path}.success_rate`, 'success rate does not match the counts');
  if (!available) {
    if (successes !== 0 || p50 !== 0 || p95 !== 0 || jitter !== 0) throw schemaError(path, 'unavailable distribution must be zeroed');
  } else if (successes === 0 || p95 < p50 || jitter !== p95 - p50) {
    throw schemaError(path, 'distribution contradicts its percentiles');
  }
  return {
    count, successes, failures, success_rate: rate,
    p50_ms: p50, p95_ms: p95, jitter_ms: jitter,
    latency_distribution_available: available
  };
}

function resolverComparisonBlock(value, path) {
  const block = object(value, path);
  allowedFields(block, [...COMPARISON_KEYS], [], path);
  const comparable = boolean(block.comparable, `${path}.comparable`);
  const match = boolean(block.match, `${path}.match`);
  const onlySystem = array(block.only_system, `${path}.only_system`, MAX_COMPARISON_VALUES)
    .map((entry, index) => text(entry, `${path}.only_system[${index}]`));
  const onlyReference = array(block.only_reference, `${path}.only_reference`, MAX_COMPARISON_VALUES)
    .map((entry, index) => text(entry, `${path}.only_reference[${index}]`));
  const gapSide = text(block.gap_side, `${path}.gap_side`, { required: false });
  if (!comparable) {
    // A lookup that never completed is a gap, never a divergence claim.
    if (match || onlySystem.length > 0 || onlyReference.length > 0) {
      throw schemaError(path, 'incomplete comparison cannot assert a divergence');
    }
    if (!COMPARISON_GAP_SIDES.has(gapSide)) throw schemaError(`${path}.gap_side`, 'unknown comparison gap side');
  } else if (gapSide !== '' || (match && (onlySystem.length > 0 || onlyReference.length > 0))) {
    throw schemaError(path, 'completed comparison is inconsistent');
  }
  return { comparable, match, only_system: onlySystem, only_reference: onlyReference, gap_side: gapSide };
}

// A shape can only carry the blocks its producer could have written, so the
// accepted key set depends on the kind, the outcome, and the error code.
const UNOBSERVED_OUTCOME_CODES = new Set(['checker_capacity_unavailable', 'checker_panic', 'network_policy_blocked']);

function aggregateKeysForKind(kind, status, code) {
  const keys = {};
  // Outcomes recorded before any target observation happened can never have had
  // an aggregate computed for them.
  if (kind === 'traceroute' || UNOBSERVED_OUTCOME_CODES.has(code)) return keys;
  keys.sample_stats = (value, fieldPath) => sampleStatsBlock(value, fieldPath);
  // Lookup comparisons require success. HTTP timings require a completed
  // response body, including a response whose status differs from expectation.
  if (status === 'healthy' && code === '' && kind === 'dns') {
    keys.resolver_comparison = (value, fieldPath) => resolverComparisonBlock(value, fieldPath);
  }
  if ((kind === 'http' || kind === 'https') &&
      ((status === 'healthy' && code === '') || (status === 'unreachable' && code === 'unexpected_status'))) {
    keys.stage_timing = (value, fieldPath) => stageTimingBlock(value, fieldPath);
  }
  return keys;
}

// Presentation also accepts producer fixtures directly. Project only closed
// labels and the same aggregate that the wire parser would admit for this kind.
export function sampleSummary(result, index, requested) {
  const path = `results[${index}]`;
  const details = ownValue(result, 'details');
  const present = details && Object.hasOwn(details, 'sample_stats');
  if (!present && requested === undefined) return null;
  const kind = enumValue(ownValue(result, 'kind'), KINDS, `${path}.kind`);
  const status = enumValue(ownValue(result, 'status'), STATUSES, `${path}.status`);
  if (kind === 'traceroute') throw schemaError(path, 'traceroute uses attempts, not samples');
  if (requested !== undefined) integer(requested, `${path}.samples`, 2, MAX_SAMPLES);
  const parse = aggregateKeysForKind(kind, status, ownValue(result, 'error_code')).sample_stats;
  if (present && !parse) throw schemaError(path, 'unexpected sample statistics for this outcome');
  const stats = present ? parse(ownValue(details, 'sample_stats'), `${path}.details.sample_stats`) : null;
  return { number: index + 1, kind, status, requested, stats,
    incomplete: requested !== undefined && requested !== stats?.count };
}

function aggregateOnlyDetailsForKind(details, kind, status, code) {
  const allowed = aggregateKeysForKind(kind, status, code);
  const keys = Object.keys(details);
  return keys.length > 0 && keys.every((key) => Object.hasOwn(allowed, key));
}

// An aggregate block that is present must be read whole against its registered
// key set; a drifted block cannot be trusted as an inert payload. The legacy
// paths tolerate extra inert keys, but a registered block is a claim rather than
// payload, so a block this kind, outcome, and code could never have produced is
// refused there too.
const AGGREGATE_BLOCK_KEYS = new Set(['sample_stats', 'resolver_comparison', 'stage_timing']);

function validatePresentAggregateBlocks(source, path, kind, status, code) {
  const details = ownValue(source, 'details');
  const allowed = aggregateKeysForKind(kind, status, code);
  for (const key of Object.keys(details)) {
    if (AGGREGATE_BLOCK_KEYS.has(key) && !Object.hasOwn(allowed, key)) {
      throw schemaError(`${path}.${key}`, 'unexpected closed block for this kind and outcome');
    }
  }
  for (const [key, validator] of Object.entries(allowed)) {
    if (Object.hasOwn(details, key)) validator(ownValue(details, key), `${path}.details.${key}`);
  }
}

// A cancelled checker can publish completed, unreached attempts alongside
// cancelled attempts. Compact reports omit the individual observations.
function normalizeCancelledTrace(source, path) {
  const d = normalizeExactResultDetails(source, path, TRACE_COUNTERS, TRACE_OBSERVATIONS);
  if (!d.attempts_cancelled || d.attempts_execution_failed !== d.attempts_cancelled || d.attempts_timed_out !== 0 ||
      d.attempts_reached !== 0 || d.attempts_failed !== d.attempts_total ||
      d.attempts_unreached + d.attempts_cancelled !== d.attempts_total ||
      (d.topology && (d.topology.reached || !d.attempts_unreached))) {
    throw schemaError(`${path}.details`, 'inconsistent trace cancellation counters');
  }
  if (!d.attempts) return d;
  let cancelled = 0;
  for (const [index, attempt] of d.attempts.entries()) {
    const key = `${path}.details.attempts[${index}]`;
    allowedFields(source.details.attempts[index], ['attempt', 'status'], ['error_code', 'message', 'topology'], key);
    if (attempt.attempt !== index + 1 || attempt.status !== 'unreachable' || (attempt.error_code && attempt.error_code !== 'cancelled')) {
      throw schemaError(key, 'inconsistent cancelled trace attempt');
    }
    if (attempt.error_code === 'cancelled') cancelled++;
  }
  if (d.attempts.length !== d.attempts_total || cancelled !== d.attempts_cancelled) {
    throw schemaError(`${path}.details.attempts`, 'trace cancellation contradicts attempt counters');
  }
  return d;
}

function enforceProducerResultShape(source, normalized, path) {
  const hasDetails = Object.hasOwn(source, 'details');
  const hasErrorCode = Object.hasOwn(source, 'error_code');
  const code = normalized.error_code;
  const noDetails = !hasDetails;
  // A shape may still list the aggregate blocks its producer could have
  // carried, so a terminal outcome can be detail-free apart from those blocks.
  const aggregateOnlyDetails = hasDetails && aggregateOnlyDetailsForKind(ownValue(source, 'details'), normalized.kind, normalized.status, code);
  const validNoDetailsTerminal = normalized.status === 'unreachable' && hasErrorCode && (noDetails || aggregateOnlyDetails) && (
    COMMON_TERMINAL_RESULT_ERRORS.has(code) ||
    (code === 'invalid_address' && INVALID_ADDRESS_RESULT_KINDS.has(normalized.kind)) ||
    (code === 'invalid_url' && (normalized.kind === 'http' || normalized.kind === 'https')) ||
    (code === 'response_read_failed' && (normalized.kind === 'http' || normalized.kind === 'https')) ||
    (code === 'service_greeting_unverified' && SERVICE_KINDS.has(normalized.kind) && normalized.status === 'degraded') ||
    (code === 'tls_downgrade' && normalized.kind === 'https') ||
    (TLS_FAILURE_CODES.has(code) && !['tls_certificate_expired', 'tls_certificate_not_yet_valid'].includes(code) && TLS_FAILURE_KINDS.has(normalized.kind)) ||
    (code === 'traceroute_unavailable' && normalized.kind === 'traceroute')
  );
  if (validNoDetailsTerminal) {
    if (aggregateOnlyDetails) validatePresentAggregateBlocks(source, path, normalized.kind, normalized.status, code);
    return;
  }

  if ((normalized.kind === 'dns' || normalized.kind === 'tcp') && normalized.status === 'unreachable' &&
      hasErrorCode && code !== 'cancelled' && COMMON_TERMINAL_RESULT_ERRORS.has(code) && hasDetails) {
    // Legacy reports retained checker details on DNS/TCP terminal outcomes.
    // The semantic tuple is still closed; only the inert detail payload is kept,
    // and an aggregate block on that path must still be read whole.
    validatePresentAggregateBlocks(source, path, normalized.kind, normalized.status, code);
    return;
  }

  if (normalized.kind === 'dns' && normalized.status === 'healthy' && !hasErrorCode && hasDetails) {
    // Legacy v1 DNS reports may carry additional checker observations. They
    // still require a details object, while the tuple itself remains closed.
    validatePresentAggregateBlocks(source, path, normalized.kind, normalized.status, code);
    return;
  }

  if (normalized.kind === 'tcp' && normalized.status === 'healthy' && !hasErrorCode) {
    normalized.details = normalizeExactResultDetails(source, path, {
      local_address: (value, fieldPath) => text(value, fieldPath, { required: false }),
      remote_address: (value, fieldPath) => text(value, fieldPath, { required: false })
    }, aggregateKeysForKind(normalized.kind, normalized.status, code));
    return;
  }

  if ((normalized.kind === 'http' || normalized.kind === 'https') && (
    (normalized.status === 'healthy' && !hasErrorCode) ||
    (normalized.status === 'unreachable' && hasErrorCode && code === 'unexpected_status')
  )) {
    if (hasDetails) normalized.details = normalizeExactResultDetails(source, path, {}, {
      ...HTTP_RESULT_DETAIL_VALIDATORS,
      ...aggregateKeysForKind(normalized.kind, normalized.status, code)
    });
    return;
  }

  // A greeting that could not be verified may still carry the aggregate block its
  // producer computed for the repeated observation, so that path reads the block whole.
  if (SERVICE_KINDS.has(normalized.kind) && normalized.status === 'degraded' &&
      hasErrorCode && code === 'service_greeting_unverified') {
    if (!hasDetails) return;
    normalized.details = normalizeExactResultDetails(source, path, {}, aggregateKeysForKind(normalized.kind, normalized.status, code));
    return;
  }

  if (PLAIN_SERVICE_KINDS.has(normalized.kind) && normalized.status === 'healthy' && !hasErrorCode) {
    normalized.details = normalizeExactResultDetails(source, path, {
      verification_scope: (value, fieldPath) => {
        if (value !== 'server_greeting') throw schemaError(fieldPath, 'unsupported verification scope');
        return value;
      }
    }, aggregateKeysForKind(normalized.kind, normalized.status, code));
    return;
  }

  if (TLS_SERVICE_KINDS.has(normalized.kind) && normalized.status === 'healthy' && !hasErrorCode) {
    normalized.details = normalizeExactResultDetails(source, path, {
      verification_scope: (value, fieldPath) => {
        if (value !== 'server_greeting') throw schemaError(fieldPath, 'unsupported verification scope');
        return value;
      }
    }, {
      certificate_expires_at: (value, fieldPath) => utcTimestamp(value, fieldPath),
      certificate_subject: (value, fieldPath) => text(value, fieldPath, { required: false }),
      cipher_suite: (value, fieldPath) => text(value, fieldPath, { required: false }),
      tls_version: nonEmptyResultText,
      ...aggregateKeysForKind(normalized.kind, normalized.status, code)
    });
    return;
  }

  if (TLS_FAILURE_KINDS.has(normalized.kind) && normalized.status === 'unreachable' && hasErrorCode &&
      (code === 'tls_certificate_expired' || code === 'tls_certificate_not_yet_valid')) {
    normalized.details = normalizeExactResultDetails(source, path, {
      certificate_not_after: (value, fieldPath) => utcTimestamp(value, fieldPath, true),
      certificate_not_before: (value, fieldPath) => utcTimestamp(value, fieldPath, true)
    }, aggregateKeysForKind(normalized.kind, normalized.status, code));
    if (Date.parse(normalized.details.certificate_not_before) >= Date.parse(normalized.details.certificate_not_after)) {
      throw schemaError(`${path}.details`, 'certificate validity range is invalid');
    }
    return;
  }

  // Pre-execution cancellations are handled by validNoDetailsTerminal above.
  const cancelledTrace = normalized.kind === 'traceroute' && normalized.status === 'unreachable' &&
    code === 'cancelled' && hasDetails && Object.hasOwn(normalized.details, 'attempts_cancelled');
  const detailedTraceCodeValid = normalized.kind === 'traceroute' && hasDetails && (
    ((normalized.status === 'healthy' || normalized.status === 'degraded') && !hasErrorCode && code === '') ||
    (normalized.status === 'unreachable' && hasErrorCode && TRACEROUTE_DETAILED_ERRORS.has(code) && code !== '')
  );
  if (detailedTraceCodeValid || cancelledTrace) {
    // Legacy full reports may contain a subset of traceroute observations.
    // Keep that omission compatibility while closing the detail-key set.
    normalized.details = cancelledTrace
      ? normalizeCancelledTrace(source, path)
      : normalizeExactResultDetails(source, path, {}, { ...TRACE_COUNTERS, ...TRACE_OBSERVATIONS });
    if (normalized.details.geoip_enrichment?.source === 'disabled' && normalized.details.geoip_provider_failures > 0) {
      throw schemaError(`${path}.details.geoip_provider_failures`, 'disabled lookup cannot have provider failures');
    }
    return;
  }

  throw schemaError(path, 'unsupported result kind, status, error code, and details combination');
}

function normalizeResult(value, index = 0) {
  const path = `results[${index}]`; const source = object(value, path);
  allowedFields(source, ['kind', 'address', 'status', 'latency_ms', 'started_at'], ['error_code', 'message', 'details'], path);
  const hasErrorCode = Object.hasOwn(source, 'error_code');
  const hasMessage = Object.hasOwn(source, 'message');
  const hasDetails = Object.hasOwn(source, 'details');
  const normalized = {
    kind: enumValue(source.kind, KINDS, `${path}.kind`), address: text(source.address, `${path}.address`, { required: false }),
    status: enumValue(source.status, STATUSES, `${path}.status`), latency_ms: integer(source.latency_ms, `${path}.latency_ms`),
    started_at: timestamp(source.started_at, `${path}.started_at`),
    error_code: hasErrorCode ? text(ownValue(source, 'error_code'), `${path}.error_code`, { required: false, max: SCHEMA_LIMITS.errorCode }) : '',
    message: hasMessage ? text(ownValue(source, 'message'), `${path}.message`, { required: false }) : ''
  };
  if (hasDetails) normalized.details = normalizeDetails(ownValue(source, 'details'), `${path}.details`);
  enforceProducerResultShape(source, normalized, path);
  return normalized;
}

function enforceReportBudget(value) {
  const stack = [{ value, key: '' }]; const seen = new WeakSet();
  let containers = 0; let stringChars = 0; let topologyNodes = 0; let topologyLinks = 0;
  while (stack.length) {
    const entry = stack.pop(); const current = entry.value;
    if (typeof current === 'string') {
      stringChars += current.length;
      if (stringChars > SCHEMA_LIMITS.reportStringChars) throw schemaError('report', 'aggregate string budget exceeded');
      continue;
    }
    if (current === null || typeof current !== 'object') continue;
    if (seen.has(current)) throw schemaError('report', 'duplicate or cyclic object exceeds aggregate budget');
    seen.add(current); containers++;
    if (containers > SCHEMA_LIMITS.reportContainers) throw schemaError('report', 'aggregate container budget exceeded');
    if (Array.isArray(current) && entry.key === 'nodes') topologyNodes += current.length;
    if (Array.isArray(current) && entry.key === 'links') topologyLinks += current.length;
    if (topologyNodes > SCHEMA_LIMITS.reportTopologyNodes || topologyLinks > SCHEMA_LIMITS.reportTopologyLinks) throw schemaError('report', 'aggregate topology budget exceeded');
    for (const key of Object.keys(current)) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw schemaError('report', 'accessor properties are not supported');
      stack.push({ value: descriptor.value, key });
    }
  }
}

const GEO_DETAIL_TEXT = Object.freeze(['city', 'region', 'country', 'country_code', 'continent', 'continent_code', 'region_code', 'postal', 'timezone', 'isp', 'network_domain']);
function geoDetailTimestamp(value, path) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || value.startsWith('0000')) {
    throw schemaError(path, 'expected Gregorian UTC millisecond timestamp');
  }
  return utcTimestamp(value, path);
}

function normalizeGeoDetails(value) {
  const path = 'report.geo_details';
  const source = object(value, path);
  exactFields(source, ['schema_version', 'total', 'omitted', 'entries'], path);
  const schema_version = integer(source.schema_version, `${path}.schema_version`, 1, 1);
  const total = integer(source.total, `${path}.total`, 0, 6200);
  const omitted = integer(source.omitted, `${path}.omitted`, 0, total);
  const rawEntries = array(source.entries, `${path}.entries`, 500);
  // Arrays also have a closed shape: dense, enumerable owned indices only.
  const indices = Array.from({length: rawEntries.length}, (_, index) => String(index));
  const arrayKeys = Reflect.ownKeys(rawEntries);
  if (arrayKeys.length !== indices.length + 1 || arrayKeys.some(key => key !== 'length' && !indices.includes(key))) {
    throw schemaError(`${path}.entries`, 'expected dense array without hooks');
  }
  requireFields(rawEntries, indices, `${path}.entries`);
  if (total !== rawEntries.length + omitted) throw schemaError(path, 'counts do not agree');
  // Canonical Go encoding includes every key, punctuation and HTML/Unicode escape;
  // number spellings and raw whitespace do not consume this standalone budget.
  let bytes = `{"schema_version":1,"total":${total},"omitted":${omitted},"entries":[]}`.length;
  let previous = '';
  const encoder = new TextEncoder();
  const entries = rawEntries.map((entry, index) => {
    const itemPath = `${path}.entries[${index}]`, item = object(entry, itemPath);
    allowedFields(item, ['address', 'provider', 'source'], [...GEO_DETAIL_TEXT, 'fetched_at', 'expires_at'], itemPath);
    const address = text(item.address, `${itemPath}.address`, {max: 45});
    if (canonicalPublicIP(address) !== address || address <= previous) throw schemaError(itemPath, 'expected sorted unique canonical public IP');
    previous = address;
    if (item.provider !== 'ipwho.is' || !['upstream', 'cache'].includes(item.source)) throw schemaError(itemPath, 'unsupported provider or source');
    const normalized = { address, provider: item.provider, source: item.source };
    let textBytes = 0;
    for (const key of GEO_DETAIL_TEXT) if (Object.hasOwn(item, key)) {
      const fieldPath = `${itemPath}.${key}`, field = text(item[key], fieldPath, {max: 256});
      goJSONStringBytes(field, fieldPath, 256); // Valid Unicode, exact UTF-8 bound.
      textBytes += encoder.encode(field).byteLength;
      if (textBytes > 1536) throw schemaError(itemPath, 'supplemental text byte limit');
      normalized[key] = field;
    }
    const hasFetched = Object.hasOwn(item, 'fetched_at'), hasExpires = Object.hasOwn(item, 'expires_at');
    if (hasFetched !== hasExpires) throw schemaError(itemPath, 'timestamps must be paired');
    if (hasFetched) {
      normalized.fetched_at = geoDetailTimestamp(item.fetched_at, `${itemPath}.fetched_at`);
      normalized.expires_at = geoDetailTimestamp(item.expires_at, `${itemPath}.expires_at`);
      if (normalized.expires_at < normalized.fetched_at) throw schemaError(itemPath, 'expiry precedes fetch');
    }
    bytes += (index ? 1 : 0) + 2;
    Object.entries(normalized).forEach(([key, field], fieldIndex) => {
      bytes += (fieldIndex ? 1 : 0) + key.length + 3 + goJSONStringBytes(field, `${itemPath}.${key}`);
    });
    if (bytes > 131072) throw schemaError(path, 'canonical Go sidecar byte limit');
    return Object.freeze(normalized);
  });
  return Object.freeze({ schema_version, total, omitted, entries: Object.freeze(entries) });
}

function indexedObservations(source, key, results, kind, parse) {
  if (!Object.hasOwn(source, key)) return {};
  const path = `report.${key}`;
  requireFields(source, [key], 'report');
  const rows = array(ownValue(source, key), path, results.length);
  if (!rows.length) throw schemaError(path, 'empty observations');
  let previous = -1;
  const observations = Array.from(rows, (value, i) => {
    const itemPath = `${path}[${i}]`;
    const row = object(value, itemPath);
    const index = integer(ownValue(row, 'result_index'), itemPath, previous + 1, results.length - 1);
    if (results[index].kind !== kind) throw schemaError(itemPath, 'wrong result kind');
    previous = index;
    return { result_index: index, ...parse(row, itemPath, results[index]) };
  });
  return { [key]: observations };
}

const RECORD_OUTCOMES = new Set(['answered', 'nxdomain', 'servfail', 'no_data', 'timeout', 'unavailable', 'not_configured', 'skipped']);
function parseRecord(row, path, result) {
  allowedFields(row, ['result_index', 'record', 'outcome', 'count'], ['latency_ms'], path);
  const record = enumValue(row.record, RECORD_TYPES, path);
  const outcome = enumValue(row.outcome, RECORD_OUTCOMES, path);
  if (outcome === 'skipped' && (result.status !== 'unreachable' ||
      !['connection_failed', 'network_policy_blocked', 'timeout', 'cancelled'].includes(result.error_code))) {
    throw schemaError(path, 'skipped reference query requires a primary DNS lookup failure');
  }
  const count = integer(row.count, path, 0, 64);
  const timed = !['not_configured', 'skipped'].includes(outcome);
  if (timed !== Object.hasOwn(row, 'latency_ms') || (count > 0) !== (outcome === 'answered')) throw schemaError(path, 'inconsistent DNS observation');
  return { record, outcome, count, ...(timed ? { latency_ms: integer(row.latency_ms, path, 0, MAX_STAGE_TIMING_MS) } : {}) };
}

function parseFamilies(row, path, result) {
  allowedFields(row, ['result_index', 'ipv4', 'ipv6'], [], path);
  const parse = value => {
    object(value, path);
    allowedFields(value, ['outcome'], ['latency_ms'], path);
    const outcome = enumValue(value.outcome, new Set(['connected', 'absent', 'timeout', 'failed']), path);
    if ((outcome === 'connected') !== Object.hasOwn(value, 'latency_ms')) throw schemaError(path, 'inconsistent family timing');
    return outcome === 'connected' ? { outcome, latency_ms: integer(value.latency_ms, path, 0, MAX_STAGE_TIMING_MS) } : { outcome };
  };
  const ipv4 = parse(row.ipv4), ipv6 = parse(row.ipv6);
  const outcomes = [ipv4.outcome, ipv6.outcome];
  if (outcomes.every(o => o === 'absent') || outcomes.includes('connected') !== (result.status === 'healthy') ||
      (result.status !== 'healthy' && result.error_code !== 'connection_failed')) throw schemaError(path, 'inconsistent family result');
  return { ipv4, ipv6 };
}

// File-only adapter: a Web download includes normalized absence sentinels.
// Do not relax the live API parser or trust a previously validated file.
export function readSavedReport(bytes) {
  if (bytes.byteLength > SCHEMA_LIMITS.responseBytes) throw schemaError('file', 'report too large');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  validateReportJSON(text, true);
  const value = object(JSON.parse(text), 'report');
  const rows = array(value.results, 'report.results', SCHEMA_LIMITS.results);
  if (value.compact_topology === null) delete value.compact_topology;
  for (const row of rows) if (row.error_code === '') delete row.error_code;
  return normalizeReport(value);
}

function normalizeReport(value) {
  enforceReportBudget(value);
  const source = object(value, 'report');
  if (Object.hasOwn(source, 'geo_details')) requireFields(source, ['geo_details'], 'report');
  requireFields(source, ['id', 'status', 'started_at', 'duration_ms', 'summary', 'results'], 'report');
  const results = array(source.results, 'report.results', SCHEMA_LIMITS.results).map(normalizeResult);
  const summarySource = object(source.summary, 'report.summary');
  requireFields(summarySource, ['total', 'passed', 'failed'], 'report.summary');
  const summary = { total: integer(summarySource.total, 'report.summary.total', 0, SCHEMA_LIMITS.results), passed: integer(summarySource.passed, 'report.summary.passed', 0, SCHEMA_LIMITS.results), failed: integer(summarySource.failed, 'report.summary.failed', 0, SCHEMA_LIMITS.results) };
  if (summary.total !== results.length || summary.passed + summary.failed !== summary.total) throw schemaError('report.summary', 'counts do not match results');
  const passed = results.filter(result => result.status === 'healthy').length;
  if (summary.passed !== passed || summary.failed !== results.length - passed) throw schemaError('report.summary', 'counts contradict result statuses');
  const status = enumValue(source.status, STATUSES, 'report.status');
  const hasDegraded = results.some(result => result.status === 'degraded');
  const expectedStatus = summary.failed === 0 ? 'healthy' : (hasDegraded || summary.passed > 0 ? 'degraded' : 'unreachable');
  if (status !== expectedStatus) throw schemaError('report.status', 'contradicts result statuses');
  const normalizedAnalysis = source.analysis === undefined || source.analysis === null ? null : normalizeAnalysis(source.analysis);
  const compactTopology = Object.hasOwn(source, 'compact_topology')
    ? normalizeCompactTopology(ownValue(source, 'compact_topology'), 'report.compact_topology', results)
    : null;
  if (compactTopology) {
    if (compactTopology.result_stats.length !== results.length || compactTopology.result_stats.some((item, index) => item.result_index !== index)) {
      throw schemaError('report.compact_topology.result_stats', 'must contain one ordered entry per result');
    }
    if (compactTopology.routes.some(route => route.result_index >= results.length)) throw schemaError('report.compact_topology.routes', 'references unknown result');
  }
  if (normalizedAnalysis) {
    for (const evidence of normalizedAnalysis.evidence) {
      const result = results[evidence.result_index];
      if (!result) throw schemaError('report.analysis.evidence', 'references unknown result');
      if (evidence.kind !== result.kind) throw schemaError('report.analysis.evidence.kind', 'does not match referenced result');
      if (Object.hasOwn(evidence, 'attempt')) {
        validateResultAttemptReference(result, evidence.attempt, 'report.analysis.evidence.attempt');
      }
    }
    for (const issue of [...normalizedAnalysis.coverage.provider_failures, ...normalizedAnalysis.coverage.limitations]) {
      const result = results[issue.result_index];
      if (!result) throw schemaError('report.analysis.coverage', 'references unknown result');
      if (issue.kind !== result.kind) throw schemaError('report.analysis.coverage.kind', 'does not match referenced result');
    }
  }
  return {
    id: text(source.id, 'report.id'), status,
    started_at: timestamp(source.started_at, 'report.started_at'), duration_ms: integer(source.duration_ms, 'report.duration_ms'),
    summary, results, analysis: normalizedAnalysis, compact_topology: compactTopology,
    ...indexedObservations(source, 'family_comparisons', results, 'tcp', parseFamilies),
    ...indexedObservations(source, 'dns_records', results, 'dns', parseRecord),
    ...(Object.hasOwn(source, 'geo_details') ? { geo_details: normalizeGeoDetails(ownValue(source, 'geo_details')) } : {})
  };
}

export {
  REQUEST_PHASES, ERROR_KINDS, SCHEMA_LIMITS,
  createRequestLane, canonicalDiagnosticsInput, canonicalTopologyInput, inputSignature,
  transitionRequest, ownsRequest, clientTimeoutMS, parseRetryAfter, normalizeRequestError, parseResponse,
  normalizeReport, normalizeAnalysis, normalizeResult, normalizeTopology, normalizeCompactTopology, normalizeGeoDetails
};
