// 把 index.html 引用的本地脚本全部内嵌，生成可单独拷贝使用的 dist/qrcode-single.html。
// 用法：node scripts/build-single-file.js
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUTPUT = path.join(ROOT, 'dist', 'qrcode-single.html');
const SCRIPT_TAG = /<script src="\.\/([^"]+)"><\/script>/g;

// 内嵌脚本里若出现 </script 会提前结束标签，转义成 <\/script，JavaScript 语义不变。
function inlineScript(code) {
  return `<script>\n${code.replace(/<\/script/gi, '<\\/script')}\n</script>`;
}

function buildSingleFile() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  return html.replace(SCRIPT_TAG, (_, src) => inlineScript(fs.readFileSync(path.join(ROOT, src), 'utf8')));
}

if (require.main === module) {
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, buildSingleFile());
  console.log(`已生成 ${path.relative(ROOT, OUTPUT)}（${fs.statSync(OUTPUT).size} 字节）`);
}

module.exports = { buildSingleFile, OUTPUT };
