const { test } = require('node:test'); const assert = require('node:assert/strict');
const memo = require('../src/bot/mcdata-memo');

test('minecraft-data answers once per version, same object, exports kept', () => {
  const before = require('minecraft-data');
  const first = before('26.1');
  assert.ok(memo.install() >= 1);
  assert.equal(memo.install(), 0, 'patched once');
  const md = require('minecraft-data');
  assert.equal(md.torikMemo, true);
  assert.equal(typeof md.Version, 'function');
  assert.equal(md('26.1'), first, 'same data as before');
  assert.equal(md('26.1'), md('26.1'));
  assert.equal(md('0.0.0-nope'), null);
  assert.equal(md('0.0.0-nope'), null);
  assert.equal(md('26.1').version.minecraftVersion !== undefined, true);
});

test('it is much faster for repeated calls (what physics does 20 times a second per bot)', () => {
  const md = require('minecraft-data');
  const time = f => { const t = process.hrtime.bigint(); for (let i = 0; i < 20000; i++) f('26.1'); return Number(process.hrtime.bigint() - t) / 1e6; };
  const orig = time(md.original), cached = time(md);
  console.log(`# 20k calls: original ${orig.toFixed(1)} ms, remembered ${cached.toFixed(1)} ms`);
  assert.ok(cached < orig);
});
