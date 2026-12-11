// 分片二维码协议：长文本拆分时给每张加分片头，扫描侧据此归位、去重并拼接。
// 分片头格式：QRP1:<批次 8 位十六进制>:<序号>/<总数>|<正文片段>，序号从 1 开始。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.QrChunks = api;
  }
})(globalThis, function () {
  const HEADER_PATTERN = /^QRP1:([0-9a-f]{8}):([1-9]\d*)\/([1-9]\d*)\|/;
  // 旧版生成器拆出的分片至少约为 H 级单张容量（1273 字节）的一半。
  const LEGACY_CHUNK_MIN_BYTES = 600;
  const textEncoder = new TextEncoder();

  function byteLength(text) {
    return textEncoder.encode(text).length;
  }

  // FNV-1a 32 位哈希，输出 8 位小写十六进制。
  function fnv1aHex(bytes) {
    let hash = 0x811c9dc5;
    for (const byte of bytes) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  // 批次标识取原文 UTF-8 字节的哈希：同一原文稳定不变，集齐后还可用来校验拼接结果。
  function batchIdOf(text) {
    return fnv1aHex(textEncoder.encode(text));
  }

  function makeHeader(batchId, index, total) {
    return `QRP1:${batchId}:${index}/${total}|`;
  }

  // 总数位数不超过原文字节数位数，按此预留分片头空间，保证每张加头后不超容量。
  function headerReserve(totalBytes) {
    return makeHeader('00000000', totalBytes, totalBytes).length;
  }

  // 按 UTF-8 字节数直接切分，各张尽量均衡，不切断字符。
  function splitText(text, maxBytes) {
    const total = byteLength(text);
    let pagesLeft = Math.ceil(total / maxBytes);
    let remaining = total;
    let target = Math.min(maxBytes, Math.ceil(remaining / pagesLeft));
    const chunks = [];
    let current = '';
    let currentBytes = 0;
    for (const ch of text) {
      const size = byteLength(ch);
      if (currentBytes + size > target && current) {
        chunks.push(current);
        remaining -= currentBytes;
        pagesLeft = Math.max(1, pagesLeft - 1);
        target = Math.min(maxBytes, Math.ceil(remaining / pagesLeft));
        current = '';
        currentBytes = 0;
      }
      current += ch;
      currentBytes += size;
    }
    chunks.push(current);
    return chunks;
  }

  // 单张放得下时原样返回；否则拆分并给每张加分片头。
  function buildPayloads(text, capacity) {
    const totalBytes = byteLength(text);
    if (totalBytes <= capacity) {
      return [text];
    }
    const batchId = batchIdOf(text);
    const chunks = splitText(text, capacity - headerReserve(totalBytes));
    return chunks.map((chunk, i) => makeHeader(batchId, i + 1, chunks.length) + chunk);
  }

  function estimatePageCount(totalBytes, capacity) {
    if (totalBytes <= capacity) {
      return 1;
    }
    return Math.ceil(totalBytes / (capacity - headerReserve(totalBytes)));
  }

  function parsePayload(text) {
    const match = HEADER_PATTERN.exec(text);
    if (!match) {
      return null;
    }
    const index = Number(match[2]);
    const total = Number(match[3]);
    if (total < 2 || index > total) {
      return null;
    }
    return { batchId: match[1], index, total, body: text.slice(match[0].length) };
  }

  class ChunkCollector {
    constructor() {
      this.reset();
    }

    reset() {
      this.batchId = null;
      this.total = 0;
      this.bodies = new Map();
    }

    get receivedCount() {
      return this.bodies.size;
    }

    missingIndexes() {
      const missing = [];
      for (let i = 1; i <= this.total; i++) {
        if (!this.bodies.has(i)) {
          missing.push(i);
        }
      }
      return missing;
    }

    // 返回 { type, chunk?, text? }，type 取值：
    // plain（无分片头）、mismatch（批次不一致）、duplicate（已收录）、added、complete、corrupted（集齐但校验失败）。
    add(payload) {
      const chunk = parsePayload(payload);
      if (!chunk) {
        return {
          type: 'plain',
          text: payload,
          maybeLegacyChunk: byteLength(payload) >= LEGACY_CHUNK_MIN_BYTES
        };
      }
      if (this.batchId && (chunk.batchId !== this.batchId || chunk.total !== this.total)) {
        return { type: 'mismatch', chunk };
      }
      if (this.bodies.has(chunk.index)) {
        return { type: 'duplicate', chunk };
      }
      this.batchId = chunk.batchId;
      this.total = chunk.total;
      this.bodies.set(chunk.index, chunk.body);
      if (this.bodies.size < this.total) {
        return { type: 'added', chunk };
      }
      const text = Array.from({ length: this.total }, (_, i) => this.bodies.get(i + 1)).join('');
      if (batchIdOf(text) !== this.batchId) {
        return { type: 'corrupted', chunk };
      }
      return { type: 'complete', chunk, text };
    }
  }

  return { byteLength, fnv1aHex, batchIdOf, buildPayloads, estimatePageCount, parsePayload, ChunkCollector };
});
