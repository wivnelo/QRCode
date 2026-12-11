const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildSingleFile, OUTPUT } = require('../scripts/build-single-file.js');

test('单文件版与当前源码一致（改了源码要重新运行 node scripts/build-single-file.js）', () => {
  assert.equal(fs.readFileSync(OUTPUT, 'utf8'), buildSingleFile());
});

test('单文件版不引用任何外部脚本，且脚本标签成对', () => {
  const html = buildSingleFile();
  assert.doesNotMatch(html, /<script[^>]*\bsrc=/);
  const opens = html.match(/<script>/g).length;
  assert.equal(opens, 5);
  assert.equal(html.match(/<\/script>/g).length, opens);
});
