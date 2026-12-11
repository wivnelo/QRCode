// 文件信封：把一个或多个小文件打包成一段 ASCII 文本，再交给 QRP1 分片协议生成二维码；接收端集齐后拆信封还原文件。
// 格式：QRF1 {"gzip":bool,"files":[{"name","mime","size","sum"},…]}\n<base64 正文>
// 正文是各文件字节按顺序首尾相接（gzip 为 true 时整体压缩）；sum 是该文件原始字节的 FNV-1a 32 位哈希。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./qr-chunks.js'));
  } else {
    root.QrFile = factory(root.QrChunks);
  }
})(globalThis, function (QrChunks) {
  const MAGIC = 'QRF1 ';
  const MAX_TOTAL_BYTES = 100 * 1024;
  const FALLBACK_NAME = 'received-file';
  const DEFAULT_MIME = 'application/octet-stream';
  // 每张分片不超过版本 20 的字节容量（ISO/IEC 18004），避免高版本过密，连续截屏也能稳定识别。
  const CHUNK_CAPACITY = { L: 858, M: 666, Q: 482, H: 382 };

  async function pipeBytes(bytes, transform) {
    const stream = new Blob([bytes]).stream().pipeThrough(transform);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function toBase64(bytes) {
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  function fromBase64(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function concatBytes(parts) {
    const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      joined.set(part, offset);
      offset += part.length;
    }
    return joined;
  }

  // 只保留文件名本身：去掉路径与控制字符，防止接收端被引导写到别处。
  function safeFileName(name) {
    const base = String(name).split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
    return base && base !== '.' && base !== '..' ? base : FALLBACK_NAME;
  }

  function isEnvelope(text) {
    return text.startsWith(MAGIC);
  }

  // files: [{ name, mime, bytes }]。压缩后更小才用 gzip，已压缩过的文件（zip、png 等）原样放入；
  // 发送端浏览器较旧、没有 CompressionStream 时也不压缩，接收端照常还原。
  async function encodeFiles(files) {
    const raw = concatBytes(files.map((file) => file.bytes));
    if (raw.length > MAX_TOTAL_BYTES) {
      throw new Error(`文件共 ${raw.length} 字节，超过上限 ${MAX_TOTAL_BYTES} 字节（100 KB）。`);
    }
    const compressed = typeof CompressionStream === 'function'
      ? await pipeBytes(raw, new CompressionStream('gzip'))
      : raw;
    const gzip = compressed.length < raw.length;
    const meta = {
      gzip,
      files: files.map(({ name, mime, bytes }) => ({
        name: safeFileName(name),
        mime: mime || DEFAULT_MIME,
        size: bytes.length,
        sum: QrChunks.fnv1aHex(bytes)
      }))
    };
    return `${MAGIC}${JSON.stringify(meta)}\n${toBase64(gzip ? compressed : raw)}`;
  }

  // 返回 [{ name, mime, size, bytes }]；格式不对或任一文件校验失败时抛出错误。
  async function decodeEnvelope(text) {
    const newline = text.indexOf('\n');
    let meta;
    let body;
    try {
      meta = JSON.parse(text.slice(MAGIC.length, newline));
      body = fromBase64(text.slice(newline + 1));
    } catch (error) {
      throw new Error('文件信封格式错误，无法解析。');
    }
    if (!Array.isArray(meta.files)) {
      throw new Error('文件信封格式错误，缺少文件清单。');
    }
    const raw = meta.gzip ? await pipeBytes(body, new DecompressionStream('gzip')) : body;
    let offset = 0;
    const files = meta.files.map(({ name, mime, size, sum }) => {
      const bytes = raw.subarray(offset, offset + size);
      offset += size;
      if (bytes.length !== size || QrChunks.fnv1aHex(bytes) !== sum) {
        throw new Error(`文件 ${safeFileName(name)} 校验失败：还原出的内容与原文件不一致。`);
      }
      return { name: safeFileName(name), mime: mime || DEFAULT_MIME, size, bytes };
    });
    if (offset !== raw.length) {
      throw new Error('文件信封校验失败：正文长度与文件清单不符。');
    }
    return files;
  }

  function buildFilePayloads(envelope, errorLevel) {
    return QrChunks.buildPayloads(envelope, CHUNK_CAPACITY[errorLevel]);
  }

  return { MAX_TOTAL_BYTES, CHUNK_CAPACITY, isEnvelope, encodeFiles, decodeEnvelope, buildFilePayloads, safeFileName };
});
