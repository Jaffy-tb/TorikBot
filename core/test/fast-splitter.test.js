const { test } = require('node:test'); const assert = require('node:assert/strict');
const framing = require('minecraft-protocol/src/transforms/framing');
const [readVarInt, writeVarInt, sizeOfVarInt] = require('protodef').types.varint;
const fastSplitter = require('../src/bot/fast-splitter');

// Seeded random numbers, so a failure can be repeated.
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
function frame(payload) { const b = Buffer.alloc(sizeOfVarInt(payload.length) + payload.length); writeVarInt(payload.length, b, 0); payload.copy(b, sizeOfVarInt(payload.length)); return b; }
function stream(rand, n) {
  const packets = [];
  for (let i = 0; i < n; i++) {
    const r = rand();
    const len = r < 0.02 ? 0 : r < 0.9 ? Math.floor(rand() * 300) : r < 0.98 ? 300 + Math.floor(rand() * 5000) : 16384 + Math.floor(rand() * 90000);   // 1-, 2- and 3-byte lengths
    const p = Buffer.alloc(len); for (let j = 0; j < len; j++) p[j] = Math.floor(rand() * 256);
    packets.push(p);
  }
  return { packets, bytes: Buffer.concat(packets.map(frame)) };
}
// Cut the bytes into reads: sometimes on packet boundaries (most real reads), sometimes anywhere.
function cut(rand, bytes, packets) {
  const bounds = []; let at = 0; for (const p of packets) { at += sizeOfVarInt(p.length) + p.length; bounds.push(at); }
  const reads = []; let pos = 0, bi = 0;
  while (pos < bytes.length) {
    let end;
    if (rand() < 0.6) { while (bi < bounds.length && bounds[bi] <= pos) bi++; end = bounds[Math.min(bounds.length - 1, bi + Math.floor(rand() * 4))]; }
    else end = pos + 1 + Math.floor(rand() * (rand() < 0.5 ? 8 : 4000));
    end = Math.min(end, bytes.length); if (end <= pos) end = pos + 1;
    reads.push(Buffer.from(bytes.subarray(pos, end))); pos = end;
  }
  return reads;
}
// Feed reads through a splitter's _transform (as the stream does, one at a time) and collect what it pushes.
function run(transform, reads, legacy = false) {
  const s = framing.createSplitter(); s.recognizeLegacyPing = legacy;
  const out = []; s.push = b => { out.push(Buffer.from(b)); return true; };
  for (const r of reads) transform.call(s, r, 'buffer', err => { if (err) throw err; });
  return { out, left: Buffer.from(s.buffer) };
}

const original = Object.getPrototypeOf(framing.createSplitter())._transform;
const fast = fastSplitter._makeTransform(writeVarInt, sizeOfVarInt);

test('the fast splitter gives the same packets as the library, however the bytes are cut (rc.94)', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const rand = rng(seed); const { packets, bytes } = stream(rand, 200); const reads = cut(rand, bytes, packets);
    const a = run(original, reads), b = run(fast, reads);
    assert.equal(b.out.length, packets.length, `seed ${seed}: every packet comes out`);
    assert.deepEqual(b.out, a.out, `seed ${seed}: same packets as the library`);
    assert.deepEqual(b.left, a.left, `seed ${seed}: same bytes left over`);
    for (let i = 0; i < packets.length; i++) assert.ok(b.out[i].equals(packets[i]));
  }
});

test('a read that stops inside the length or the packet waits for the rest, like the library (rc.94)', () => {
  const big = Buffer.alloc(70000, 7), bytes = Buffer.concat([frame(Buffer.from('hi')), frame(big)]);
  for (const cutAt of [1, 3, 4, 5, 6, 100, bytes.length - 1]) {
    const reads = [bytes.subarray(0, cutAt), bytes.subarray(cutAt)].map(b => Buffer.from(b));
    const a = run(original, reads), b = run(fast, reads);
    assert.deepEqual(b.out, a.out); assert.equal(b.out.length, 2); assert.ok(b.out[1].equals(big));
    const half = run(fast, [reads[0]]), halfLib = run(original, [reads[0]]);
    assert.deepEqual(half.out, halfLib.out); assert.deepEqual(half.left, halfLib.left);
  }
  const bad = Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);   // "varint is too big": both wait
  assert.deepEqual(run(fast, [bad]), run(original, [bad]));
});

test('the length reader matches protodef, and gives no answer where protodef throws (rc.94)', () => {
  for (const v of [0, 1, 127, 128, 255, 300, 16383, 16384, 2097151, 2097152, 268435455, 2147483647]) {
    const b = Buffer.alloc(8); const size = writeVarInt(v, b, 0);
    assert.deepEqual(fastSplitter._peekVarInt(b, 0), readVarInt(b, 0));
    assert.equal(fastSplitter._peekVarInt(b.subarray(0, size - 1), 0), null);
    assert.throws(() => readVarInt(b.subarray(0, size - 1), 0), e => e.partialReadError);
  }
  assert.equal(fastSplitter._peekVarInt(Buffer.alloc(0), 0), null);
});

test('the legacy server list ping is handled as the library does (rc.94)', () => {
  for (const reads of [[Buffer.from([0xfe])], [Buffer.from([0xfe, 0x01, 0xfa, 0x00])]]) {
    assert.deepEqual(run(fast, reads, true), run(original, reads, true));
  }
});

test('install patches the Splitter once, the TORIKBOT_FAST_SPLITTER=off switch keeps the library, and a real splitter stream still works (rc.94)', async () => {
  const proto = Object.getPrototypeOf(framing.createSplitter());
  const before = proto._transform;
  assert.equal(fastSplitter.install({ env: { TORIKBOT_FAST_SPLITTER: 'off' } }), 0);
  assert.equal(proto._transform, before);
  assert.ok(fastSplitter.install({ env: {} }) >= 1);
  assert.equal(proto._transform.torikFast, true);
  assert.equal(proto._transform.original, before);
  assert.equal(fastSplitter.install({ env: {} }), 0, 'second install does nothing');
  // End to end through the stream machinery, as the client pipes socket -> splitter.
  const rand = rng(99); const { packets, bytes } = stream(rand, 300); const reads = cut(rand, bytes, packets);
  const viaStream = async () => {
    const s = framing.createSplitter(); const got = [];
    s.on('data', b => got.push(Buffer.from(b)));
    await new Promise((resolve, reject) => { s.on('error', reject); s.on('end', resolve); for (const r of reads) s.write(r); s.end(); });
    return got;
  };
  const got = await viaStream();
  proto._transform = before;   // the library again, for the comparison and for other test files
  const lib = await viaStream();
  // A stream drops empty chunks (both ways); real packets always hold at least their id.
  const real = packets.filter(p => p.length);
  assert.equal(got.length, real.length);
  for (let i = 0; i < real.length; i++) assert.ok(got[i].equals(real[i]));
  assert.deepEqual(got, lib);
});
