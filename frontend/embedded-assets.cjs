// Exact byte contract of frontend/embed.go's sole HTML transformation.
const assert = require('node:assert/strict');
const standalone = Buffer.from('id="api-base-url" type="url" value="http://localhost:9090"');
const sameOrigin = Buffer.from('id="api-base-url" type="url" value="" data-api-same-origin="true" readonly title="내장 UI는 현재 주소의 API에 연결합니다."');
function expectedEmbeddedAsset(name, source) {
  assert.ok(Buffer.isBuffer(source));
  if (name !== 'index.html') return source;
  const at = source.indexOf(standalone);
  assert.ok(at >= 0 && source.indexOf(standalone, at + standalone.length) === -1,
    'embedded HTML requires exactly one standalone API input');
  return Buffer.concat([source.subarray(0, at), sameOrigin, source.subarray(at + standalone.length)]);
}
module.exports = { expectedEmbeddedAsset };
