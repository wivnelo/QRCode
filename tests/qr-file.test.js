const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { ChunkCollector } = require('../qr-chunks.js');
const { MAX_TOTAL_BYTES, isEnvelope, encodeFiles, decodeEnvelope, buildFilePayloads, safeFileName } = require('../qr-file.js');
const { renderToRgba, decodeRgba } = require('./render-qr.js');

const SOURCE_TEXT = Array.from({ length: 300 }, (_, i) => `SELECT * FROM t WHERE id = ${i}; -- 中文注释 ${i}\n`).join('');
const SOURCE_FILE = { name: 'query.sql', mime: 'application/sql', bytes: new TextEncoder().encode(SOURCE_TEXT) };

test('文本文件经信封往返后逐字节一致，且启用 gzip', async () => {
  const envelope = await encodeFiles([SOURCE_FILE]);
  assert.ok(isEnvelope(envelope));
  assert.ok(envelope.length < SOURCE_FILE.bytes.length, '源码类文件压缩后应更短');
  assert.match(envelope, /"gzip":true/);
  const [file] = await decodeEnvelope(envelope);
  assert.equal(file.name, 'query.sql');
  assert.equal(file.mime, 'application/sql');
  assert.equal(file.size, SOURCE_FILE.bytes.length);
  assert.deepEqual(file.bytes, SOURCE_FILE.bytes);
});

test('压缩不划算的二进制文件原样放入', async () => {
  const bytes = new Uint8Array(randomBytes(4096));
  const envelope = await encodeFiles([{ name: 'blob.bin', mime: '', bytes }]);
  assert.match(envelope, /"gzip":false/);
  const [file] = await decodeEnvelope(envelope);
  assert.equal(file.mime, 'application/octet-stream');
  assert.deepEqual(file.bytes, bytes);
});

test('发送端浏览器没有 CompressionStream 时不压缩，仍可还原', async () => {
  const original = globalThis.CompressionStream;
  delete globalThis.CompressionStream;
  let envelope;
  try {
    envelope = await encodeFiles([SOURCE_FILE]);
  } finally {
    globalThis.CompressionStream = original;
  }
  assert.match(envelope, /"gzip":false/);
  const [file] = await decodeEnvelope(envelope);
  assert.deepEqual(file.bytes, SOURCE_FILE.bytes);
});

test('多个文件（含空文件）打进同一个信封，按顺序逐个还原', async () => {
  const inputs = [
    SOURCE_FILE,
    { name: 'empty.md', mime: 'text/markdown', bytes: new Uint8Array() },
    { name: 'blob.bin', mime: '', bytes: new Uint8Array(randomBytes(300)) }
  ];
  const files = await decodeEnvelope(await encodeFiles(inputs));
  assert.deepEqual(files.map((f) => f.name), ['query.sql', 'empty.md', 'blob.bin']);
  files.forEach((file, i) => assert.deepEqual(file.bytes, inputs[i].bytes));
});

test('文件总大小超过 100 KB 时拒绝', async () => {
  const half = { name: 'half.txt', mime: 'text/plain', bytes: new Uint8Array(MAX_TOTAL_BYTES / 2) };
  await encodeFiles([half, half]);
  await assert.rejects(encodeFiles([half, half, { name: 'one.txt', mime: '', bytes: new Uint8Array(1) }]), /超过上限/);
});

test('文件名只保留最后一段，去掉路径和控制字符', () => {
  assert.equal(safeFileName('../../etc/passwd'), 'passwd');
  assert.equal(safeFileName('C:\\Users\\a\\报告.md'), '报告.md');
  assert.equal(safeFileName('a\u0000b.txt'), 'ab.txt');
  assert.equal(safeFileName('..'), 'received-file');
  assert.equal(safeFileName(''), 'received-file');
});

test('内容被篡改或信封损坏时报错', async () => {
  const envelope = await encodeFiles([{ name: 'a.txt', mime: 'text/plain', bytes: new TextEncoder().encode('hello world') }]);
  const tampered = envelope.replace(/"sum":"[0-9a-f]{8}"/, '"sum":"00000000"');
  await assert.rejects(decodeEnvelope(tampered), /a\.txt 校验失败/);
  await assert.rejects(decodeEnvelope(envelope.replace('"size":11', '"size":5')), /校验失败/);
  await assert.rejects(decodeEnvelope('QRF1 not-json\nAAAA'), /格式错误/);
});

test('普通文本不会被当作文件信封', () => {
  assert.equal(isEnvelope('https://example.com'), false);
  assert.equal(isEnvelope('QRP1:0123abcd:1/2|x'), false);
});

for (const level of ['L', 'M', 'Q', 'H']) {
  test(`文件分片每张不超过版本 20（${level}）`, async () => {
    const payloads = buildFilePayloads(await encodeFiles([SOURCE_FILE]), level);
    assert.ok(payloads.length > 1);
    for (const payload of payloads) {
      assert.ok(renderToRgba(payload, level).version <= 20);
    }
  });
}

test('端到端：文件 → 信封 → 分片二维码 → jsQR 乱序识别 → 收集 → 还原逐字节一致', async () => {
  const payloads = buildFilePayloads(await encodeFiles([SOURCE_FILE]), 'M');
  const collector = new ChunkCollector();
  let result;
  for (const payload of [...payloads].reverse()) {
    const decoded = decodeRgba(renderToRgba(payload, 'M'));
    assert.equal(decoded, payload);
    result = collector.add(decoded);
  }
  assert.equal(result.type, 'complete');
  const [file] = await decodeEnvelope(result.text);
  assert.equal(file.name, 'query.sql');
  assert.deepEqual(file.bytes, SOURCE_FILE.bytes);
});

test('小文件单张放得下时只有一张二维码、不加分片头，收集器按普通内容返回信封', async () => {
  const envelope = await encodeFiles([{ name: 'tiny.md', mime: 'text/markdown', bytes: new TextEncoder().encode('# hi') }]);
  const payloads = buildFilePayloads(envelope, 'M');
  assert.deepEqual(payloads, [envelope]);
  const result = new ChunkCollector().add(payloads[0]);
  assert.equal(result.type, 'plain');
  assert.equal((await decodeEnvelope(result.text))[0].name, 'tiny.md');
});
