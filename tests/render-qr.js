// 测试辅助：用仓库内 qrcode-generator 把文本画成 RGBA 像素，再用 jsQR 解码，模拟真实的生成与识别。
const qrcode = require('../qrcode-generator.js');
const jsQR = require('../vendor/jsqr/jsQR.js');

qrcode.stringToBytes = (str) => Array.from(new TextEncoder().encode(str));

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
  return { pixels, size, version: (modules - 17) / 4 };
}

function decodeRgba({ pixels, size }) {
  const code = jsQR(pixels, size, size, { inversionAttempts: 'dontInvert' });
  return code ? code.data : null;
}

module.exports = { renderToRgba, decodeRgba };
