const test = require('node:test');
const assert = require('node:assert/strict');
const qrcode = require('../qrcode-generator.js');
const jsQR = require('../vendor/jsqr/jsQR.js');
const { byteLength, batchIdOf, buildPayloads, estimatePageCount, parsePayload, ChunkCollector } = require('../qr-chunks.js');

const MAX_BYTES = { L: 2953, M: 2331, Q: 1663, H: 1273 };
const LONG_TEXT = Array.from({ length: 400 }, (_, i) => `第${i}行：混合 ASCII、中文与表情 😀🚀。\n`).join('');

qrcode.stringToBytes = (str) => Array.from(new TextEncoder().encode(str));

function chunkPayload(batchId, index, total, body) {
  return `QRP1:${batchId}:${index}/${total}|${body}`;
}

test('单张放得下时原样输出，不加分片头', () => {
  assert.deepEqual(buildPayloads('hello 世界', MAX_BYTES.M), ['hello 世界']);
  const exact = 'a'.repeat(MAX_BYTES.H);
  assert.deepEqual(buildPayloads(exact, MAX_BYTES.H), [exact]);
  assert.equal(estimatePageCount(MAX_BYTES.H, MAX_BYTES.H), 1);
});

for (const level of Object.keys(MAX_BYTES)) {
  test(`拆分后每张带头、不超容量且可还原（${level}）`, () => {
    const cap = MAX_BYTES[level];
    const payloads = buildPayloads(LONG_TEXT, cap);
    assert.ok(payloads.length > 1);
    assert.equal(payloads.length, estimatePageCount(byteLength(LONG_TEXT), cap));
    const chunks = payloads.map(parsePayload);
    chunks.forEach((chunk, i) => {
      assert.equal(chunk.batchId, batchIdOf(LONG_TEXT));
      assert.equal(chunk.index, i + 1);
      assert.equal(chunk.total, payloads.length);
      assert.ok(byteLength(payloads[i]) <= cap);
    });
    assert.equal(chunks.map((c) => c.body).join(''), LONG_TEXT);
  });
}

test('批次标识对同一原文稳定，对不同原文不同', () => {
  assert.equal(batchIdOf(LONG_TEXT), batchIdOf(LONG_TEXT));
  assert.notEqual(batchIdOf(LONG_TEXT), batchIdOf(`${LONG_TEXT}!`));
  assert.match(batchIdOf(''), /^[0-9a-f]{8}$/);
});

test('非法分片头按普通文本处理', () => {
  assert.equal(parsePayload('QRP1:0123abcd:3/2|x'), null);
  assert.equal(parsePayload('QRP1:0123abcd:1/1|x'), null);
  assert.equal(parsePayload('QRP1:0123abcd:0/2|x'), null);
  assert.equal(parsePayload('QRP1:XYZ:1/2|x'), null);
  assert.equal(parsePayload('https://example.com'), null);
  assert.deepEqual(parsePayload('QRP1:0123abcd:2/3|a|b'), { batchId: '0123abcd', index: 2, total: 3, body: 'a|b' });
});

test('乱序收集、去重、进度与缺失序号', () => {
  const payloads = buildPayloads(LONG_TEXT, MAX_BYTES.H);
  const total = payloads.length;
  assert.ok(total >= 3);
  const collector = new ChunkCollector();

  assert.equal(collector.add(payloads[total - 1]).type, 'added');
  assert.equal(collector.add(payloads[total - 1]).type, 'duplicate');
  assert.equal(collector.receivedCount, 1);
  assert.deepEqual(collector.missingIndexes(), Array.from({ length: total - 1 }, (_, i) => i + 1));

  for (let i = total - 2; i >= 1; i--) {
    assert.equal(collector.add(payloads[i]).type, 'added');
  }
  assert.deepEqual(collector.missingIndexes(), [1]);

  const result = collector.add(payloads[0]);
  assert.equal(result.type, 'complete');
  assert.equal(result.text, LONG_TEXT);
  assert.deepEqual(collector.missingIndexes(), []);
  assert.equal(collector.add(payloads[0]).type, 'duplicate');
});

test('批次或总数不一致的分片被拒绝且不影响已收进度', () => {
  const collector = new ChunkCollector();
  const ours = buildPayloads(LONG_TEXT, MAX_BYTES.M);
  const others = buildPayloads(`${LONG_TEXT}另一份`, MAX_BYTES.M);
  collector.add(ours[0]);

  const rejected = collector.add(others[1]);
  assert.equal(rejected.type, 'mismatch');
  assert.equal(rejected.chunk.batchId, batchIdOf(`${LONG_TEXT}另一份`));
  assert.equal(collector.add(chunkPayload(collector.batchId, 2, ours.length + 1, 'x')).type, 'mismatch');
  assert.equal(collector.receivedCount, 1);
  assert.equal(collector.batchId, batchIdOf(LONG_TEXT));

  collector.reset();
  assert.equal(collector.add(others[1]).type, 'added');
});

test('无分片头的二维码直接返回内容，长内容标记为疑似旧分片', () => {
  const collector = new ChunkCollector();
  assert.deepEqual(collector.add('https://example.com'), {
    type: 'plain',
    text: 'https://example.com',
    maybeLegacyChunk: false
  });
  const legacyChunk = LONG_TEXT.slice(0, 700);
  assert.equal(collector.add(legacyChunk).maybeLegacyChunk, true);
  assert.equal(collector.batchId, null);
});

test('集齐但内容与批次哈希不符时报告校验失败', () => {
  const collector = new ChunkCollector();
  collector.add(chunkPayload('0123abcd', 1, 2, 'foo'));
  assert.equal(collector.add(chunkPayload('0123abcd', 2, 2, 'bar')).type, 'corrupted');
});

// 端到端：用仓库内 qrcode-generator 生成，再用 jsQR 解码，乱序交给收集器。
function renderToRgba(text, level, scale = 3, margin = 4) {
  let qr;
  for (let type = 1; type <= 40; type++) {
    try {
      qr = qrcode(type, level);
      qr.addData(text);
      qr.make();
      break;
    } catch (error) {
      qr = null;
    }
  }
  const modules = qr.getModuleCount();
  const size = (modules + margin * 2) * scale;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const row = Math.floor(y / scale) - margin;
      const col = Math.floor(x / scale) - margin;
      if (row >= 0 && col >= 0 && row < modules && col < modules && qr.isDark(row, col)) {
        const offset = (y * size + x) * 4;
        pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 0;
      }
    }
  }
  return { pixels, size };
}

test('端到端：生成的分片二维码经 jsQR 解码后可乱序拼回原文', () => {
  const payloads = buildPayloads(LONG_TEXT, MAX_BYTES.M);
  const collector = new ChunkCollector();
  let result;
  for (const payload of [...payloads].reverse()) {
    const { pixels, size } = renderToRgba(payload, 'M');
    const decoded = jsQR(pixels, size, size, { inversionAttempts: 'dontInvert' });
    assert.ok(decoded, '应能识别二维码');
    assert.equal(decoded.data, payload);
    result = collector.add(decoded.data);
  }
  assert.equal(result.type, 'complete');
  assert.equal(result.text, LONG_TEXT);
});
