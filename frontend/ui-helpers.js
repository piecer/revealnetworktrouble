import { label as lexLabel, resolveLang } from './lexicon.js';
import { SCHEMA_LIMITS } from './state.js';

// U-2: display strings resolve through the ko/en lexicon; contract codes and
// canonical English sentences stay intact (dataset values, human export, guide).
export function langFor(doc) {
  return resolveLang(doc?.defaultView?.location?.search ?? '');
}

export function makeNode(doc, tag, text, className) {
  const element = doc.createElement(tag);
  if (text !== undefined) element.textContent = String(text);
  if (className) element.className = className;
  return element;
}

export async function readResponseText(response, lang, maxBytes = SCHEMA_LIMITS.responseBytes) {
  function oversizedResponseError() {
    return { kind: 'invalid-response', code: 'response_too_large', message: lexLabel('request.response_too_large', lang), retryable: false };
  }
  const declared = Number(response?.headers?.get?.('Content-Length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw oversizedResponseError();
  if (response?.body?.getReader) {
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let total = 0; let text = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { try { await reader.cancel(); } catch { /* size error remains authoritative */ } throw oversizedResponseError(); }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  }
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw oversizedResponseError();
  return text;
}
