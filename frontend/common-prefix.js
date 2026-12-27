// 공통 구간 계산: 여러 IP 주소를 입력받아 동일 family(IPv4/IPv6) 내에서
// 모든 주소가 공유하는 가장 긴 공통 접두(longest common prefix, LCP)를
// CIDR·범위로 산출한다. 순수 함수만 제공해 DOM/UI 측과 분리하고 단위 테스트에
// 유리하게 한다. BigInt로 IPv4(32비트)/IPv6(128비트) 비트 공간을 다루며
// min/max XOR으로 O(1)에 공통 접두 길이를 결정한다.

export const COMMON_MAX_ADDRESSES = 64; // DOM/작업량 상한: 초과 입력은 생략 보고
export const COMMON_MAX_INPUT_CHARS = 8192; // 분할 전 textarea 메모리/작업량 상한

const V4_WIDTH = 32;
const V6_WIDTH = 128;

function ipv4Bytes(text) {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const bytes = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const byte = Number(part);
    if (byte > 255) return null;
    bytes.push(byte);
  }
  return bytes;
}

function ipv6Words(address) {
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const parseHalf = (half, allowV4Tail) => {
    if (half === '') return [];
    const raw = half.split(':');
    const words = [];
    for (let i = 0; i < raw.length; i++) {
      const part = raw[i];
      if (part.includes('.')) {
        if (!allowV4Tail || i !== raw.length - 1) return null;
        const v4 = ipv4Bytes(part);
        if (!v4) return null;
        words.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
        words.push(Number.parseInt(part, 16));
      }
    }
    return words;
  };
  const left = parseHalf(halves[0], halves.length === 1);
  const right = halves.length === 2 ? parseHalf(halves[1], true) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  return missing < 1 ? null : [...left, ...Array(missing).fill(0), ...right];
}

// IPv4는 4바이트, IPv6는 8개 단어. mapped IPv4는 zone 없이 IPv4로 취급한다.
function parseLiteral(text) {
  if (!text.includes(':')) {
    const parts = ipv4Bytes(text);
    return parts && { parts, zone: '' };
  }
  const zoneAt = text.indexOf('%');
  if (zoneAt === text.length - 1) return null;
  const words = ipv6Words(zoneAt < 0 ? text : text.slice(0, zoneAt));
  if (!words) return null;
  if (words[5] === 0xffff && words.slice(0, 5).every(word => word === 0)) {
    return { parts: [words[6] >> 8, words[6] & 255, words[7] >> 8, words[7] & 255], zone: '' };
  }
  return { parts: words, zone: zoneAt < 0 ? '' : text.slice(zoneAt + 1) };
}

export function canonicalIP(text) {
  const ip = parseLiteral(text);
  if (!ip) return null;
  if (ip.parts.length === 4) return ip.parts.join('.');
  return formatIPv6(ip.parts) + (ip.zone ? `%${ip.zone}` : '');
}

// 라벨 키는 유효한 canonical IP다. 동일한 IPv6 주소만 zone 순서로 정렬한다.
export function compareCanonicalIP(left, right) {
  const a = parseLiteral(left), b = parseLiteral(right);
  if (a.parts.length !== b.parts.length) return a.parts.length - b.parts.length;
  for (let i = 0; i < a.parts.length; i++) {
    if (a.parts[i] !== b.parts[i]) return a.parts[i] - b.parts[i];
  }
  return a.zone.localeCompare(b.zone);
}

// 접두 비교에서는 IPv6 zone을 제외하되 빈 zone은 허용하지 않는다.
export function parseAddressBits(rawText) {
  const text = String(rawText ?? '').trim();
  if (!text || text.includes(' ')) return null;
  const ip = parseLiteral(text);
  if (!ip) return null;
  const v4 = ip.parts.length === 4;
  const shift = v4 ? 8n : 16n;
  const value = ip.parts.reduce((acc, part) => (acc << shift) | BigInt(part), 0n);
  return { family: v4 ? 'v4' : 'v6', width: v4 ? V4_WIDTH : V6_WIDTH, value };
}

// BigInt 값 -> canonical 문자열 (v4는 dotted, v6는 compact)
function formatValue(value, family) {
  if (family === 'v4') {
    const bytes = [];
    for (let shift = 24; shift >= 0; shift -= 8) bytes.push(Number((value >> BigInt(shift)) & 0xffn));
    return bytes.join('.');
  }
  const words = [];
  for (let shift = 112; shift >= 0; shift -= 16) words.push(Number((value >> BigInt(shift)) & 0xffffn));
  return formatIPv6(words);
}

function formatIPv6(words) {
  // 최장 연속 0 단어를 '::'로 압축 (최소 2개일 때만, 없으면 평탄화)
  let bestStart = -1, bestLen = 0;
  for (let i = 0; i < words.length;) {
    if (words[i] !== 0) { i++; continue; }
    let j = i; while (j < words.length && words[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) [bestStart, bestLen] = [i, j - i];
    i = j;
  }
  const hex = w => w.toString(16);
  if (bestStart < 0) return words.map(hex).join(':');
  const before = words.slice(0, bestStart).map(hex).join(':');
  const after = words.slice(bestStart + bestLen).map(hex).join(':');
  return `${before}::${after}`;
}

// 한 family 그룹의 LCP를 계산. members는 parseAddressBits 결과 배열(>=2개).
function computeGroup(members) {
  let min = members[0].value, max = members[0].value;
  for (const member of members.slice(1)) {
    if (member.value < min) min = member.value;
    if (member.value > max) max = member.value;
  }
  const width = members[0].width;
  let shared; // 공유 비트 수 (0..width)
  if (min === max) {
    shared = width;
  } else {
    const diff = min ^ max;
    let bitLen = 0, cursor = diff;
    while (cursor !== 0n) { cursor >>= 1n; bitLen++; } // 정확한 비트 길이 (BigInt)
    shared = width - bitLen;
  }
  const family = members[0].family;
  const freeBits = BigInt(width - shared);
  const lowMask = freeBits > 0n ? (1n << freeBits) - 1n : 0n;
  const first = min & ~lowMask; // 범위 하한: 하위 자유 비트를 모두 0 (네트워크 주소)
  const last = min | lowMask;   // 범위 상한: 하위 자유 비트를 모두 1
  const rangeFirst = formatValue(first, family);
  return {
    family,
    count: members.length,
    sharedBits: shared,
    cidr: `${rangeFirst}/${shared}`, // 네트워크 주소로 표기
    rangeFirst,
    rangeLast: formatValue(last, family),
    firstDiffBit: shared === width ? null : shared + 1, // MSB=1 기준 첫 다름 비트(공유 비트 바로 다음)
    members: members.map(m => ({ canonical: formatValue(m.value, family) }))
  };
}

// 입력 주소 목록 -> family별 공통 구간 그룹 + 생략 보고.
export function commonPrefix(rawAddresses = []) {
  const rawList = Array.isArray(rawAddresses) ? rawAddresses : [rawAddresses];
  const truncated = rawList.length > COMMON_MAX_ADDRESSES;
  const working = truncated ? rawList.slice(0, COMMON_MAX_ADDRESSES) : [...rawList];

  const groups = new Map(); // family -> members[]
  const skipped = [];
  for (const raw of working) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    const bits = parseAddressBits(text);
    if (!bits) { skipped.push({ raw: text, reason: 'invalid' }); continue; }
    if (!groups.has(bits.family)) groups.set(bits.family, []);
    groups.get(bits.family).push(bits);
  }

  const resultGroups = [];
  for (const [family, members] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (members.length < 2) {
      // 같은 family 주소가 하나뿐이면 비교 대상이 없어 공통 구간을 계산하지 않는다.
      const canonical = formatValue(members[0].value, family);
      resultGroups.push({
        family, count: members.length, sharedBits: null, cidr: null,
        rangeFirst: canonical,
        rangeLast: null, firstDiffBit: null, alone: true,
        members: [{ canonical }]
      });
    } else {
      resultGroups.push({ ...computeGroup(members), alone: false });
    }
  }

  return {
    totalInput: rawList.length,
    analyzed: Math.min(rawList.length, COMMON_MAX_ADDRESSES),
    truncated,
    parsed: [...groups.values()].reduce((n, m) => n + m.length, 0),
    skipped,
    groups: resultGroups
  };
}
