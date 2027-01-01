const { corePath } = require('./helpers/host');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createPackIcons, lookOf } = require('../src/storage/pack-icons');
const { createResolver, iconUrl, cleanLook } = require('../src/storage/item-icons');

const bundled = path.join(__dirname, '../packs');
const png = tag => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tag)]);
const cmd = (s, f) => ({ cmd: { strings: s ? [String(s)] : [], floats: f != null ? [f] : [], flags: [] } });
function tmp(t) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; }
function put(root, rel, data) { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data)); }
// Smallest valid zip with deflated entries, to exercise core's reader.
function makeZip(files) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
    const data = zlib.deflateRawSync(raw), n = Buffer.from(name);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    locals.push(l, n, data); centrals.push(c, n); offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(centrals.length / 2, 8); e.writeUInt16LE(centrals.length / 2, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, e]);
}

test('bundled icons: matter and its gear by id, other ProjectE items by model number', t => {
  const ci = require(path.join(corePath, 'src/shared/custom-items'));
  globalThis.TorikBotLib = { customItems: ci }; t.after(() => { delete globalThis.TorikBotLib; });
  const p = createPackIcons({ dirs: [{ dir: bundled }] }), art = f => fs.readFileSync(path.join(bundled, 'projecte/assets/minecraft/textures/item', f + '.png'));
  for (const key of ci.keys()) assert.ok(p.resolve(ci.baseOf(key), { key })?.buffer, key);
  assert.deepEqual(p.resolve('paper', { key: 'projecte:red_matter' }).buffer, art('red'));
  assert.deepEqual(p.resolve('slime_ball', { key: 'projecte:dark_matter' }).buffer, art('dark'));
  assert.deepEqual(p.resolve('netherite_pickaxe', { key: 'projecte:red_matter_pickaxe' }).buffer, art('rm_tools/pickaxe'));
  assert.ok(p.resolve('black_concrete', cmd(1))?.buffer, 'dark matter block');
  assert.ok(p.resolve('coal', cmd(3))?.buffer, 'aeternalis fuel');
  assert.equal(p.resolve('netherite_pickaxe', cmd(99)), null);
  assert.equal(p.resolve('netherite_pickaxe', null), null);
});
test('plain items and unknown model data keep vanilla icons', () => {
  const p = createPackIcons({ dirs: [{ dir: bundled }] });
  assert.equal(p.resolve('slime_ball', null), null);
  assert.equal(p.resolve('slime_ball', cmd(99)), null);
  assert.equal(p.resolve('stone', cmd(1)), null);
});
test('a dropped-in zip wins over the bundled pack; zips need core zip reader', t => {
  globalThis.TorikBotLib = { zip: require(path.join(corePath, 'src/plugins/zip')) };
  t.after(() => { delete globalThis.TorikBotLib; });
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'server-abc.zip'), makeZip({
    'MyPack/assets/minecraft/items/slime_ball.json': { model: { type: 'select', property: 'custom_model_data', fallback: { type: 'model', model: 'item/slime_ball' }, cases: [{ when: ['1', 'x'], model: { type: 'model', model: 'custom:item/orb' } }] } },
    'MyPack/assets/custom/models/item/orb.json': { parent: 'item/generated', textures: { layer0: 'custom:item/orb' } },
    'MyPack/assets/custom/textures/item/orb.png': png('orb')
  }));
  const p = createPackIcons({ dirs: [{ dir }, { dir: bundled }] });
  const hit = p.resolve('slime_ball', cmd(1));
  assert.equal(hit.pack, 'server-abc.zip'); assert.deepEqual(hit.buffer, png('orb'));
  // Not in the zip: falls through to the bundled pack.
  assert.ok(p.resolve('coal', cmd(1))?.buffer);
});
test('range_dispatch, condition, item_model and pre-1.21.4 overrides', t => {
  const dir = tmp(t), root = path.join(dir, 'pack');
  put(root, 'assets/minecraft/items/paper.json', { model: { type: 'range_dispatch', property: 'custom_model_data', fallback: { type: 'model', model: 'item/paper' }, entries: [{ threshold: 10, model: { type: 'model', model: 'item/ten' } }, { threshold: 20, model: { type: 'condition', property: 'custom_model_data', on_true: { type: 'model', model: 'item/lit' }, on_false: { type: 'model', model: 'item/twenty' } } }] } });
  for (const n of ['ten', 'twenty', 'lit', 'gem', 'old']) { put(root, `assets/minecraft/models/item/${n}.json`, { parent: 'item/generated', textures: { layer0: `item/${n}` } }); put(root, `assets/minecraft/textures/item/${n}.png`, png(n)); }
  put(root, 'assets/shop/items/gem.json', { model: { type: 'model', model: 'minecraft:item/gem' } });
  put(root, 'assets/minecraft/models/item/stick.json', { parent: 'item/handheld', textures: { layer0: 'item/stick' }, overrides: [{ predicate: { custom_model_data: 5 }, model: 'item/old' }] });
  put(root, 'assets/minecraft/models/item/vanillaish.json', { parent: 'item/generated', textures: { layer0: 'block/stone' } });
  put(root, 'assets/minecraft/items/flint.json', { model: { type: 'select', property: 'custom_model_data', fallback: { type: 'model', model: 'item/flint' }, cases: [{ when: 'v', model: { type: 'model', model: 'item/vanillaish' } }] } });
  const p = createPackIcons({ dirs: [{ dir }] });
  const tag = r => r?.buffer?.subarray(8).toString();
  assert.equal(tag(p.resolve('paper', cmd(null, 12))), 'ten');
  assert.equal(tag(p.resolve('paper', cmd(null, 25))), 'twenty');
  assert.equal(tag(p.resolve('paper', { cmd: { floats: [25], strings: [], flags: [true] } })), 'lit');
  assert.equal(p.resolve('paper', cmd(null, 3)), null);
  assert.equal(tag(p.resolve('paper', { model: 'shop:gem' })), 'gem');
  assert.equal(tag(p.resolve('stick', cmd(null, 7))), 'old');
  assert.deepEqual(p.resolve('flint', cmd('v')), { texture: 'block/stone' });
});
test('lookOf reads components; URLs carry only clean look data', () => {
  const d = { components: [{ type: 'minecraft:custom_model_data', data: { floats: [1], flags: [], strings: ['1'], colors: [] } }, { type: 'item_model', data: 'shop:gem' }] };
  assert.deepEqual(lookOf(d), { model: 'shop:gem', cmd: { floats: [1], strings: ['1'], flags: [] } });
  assert.deepEqual(lookOf({ components: [{ type: 'custom_model_data', data: 4 }] }), { cmd: { floats: [4], strings: [], flags: [] } });
  assert.equal(lookOf({ components: [{ type: 'damage', data: 3 }] }), null);
  assert.match(iconUrl('slime_ball', null, lookOf(d)), /\?v=20&look=%7B/);
  assert.equal(iconUrl('stone', null, null), '/api/icons/stone?v=20');
  assert.equal(cleanLook('{"model":"../../etc"}'), null);
  assert.equal(cleanLook('x'.repeat(700)), null);
});
test('resolver: variant override first, then pack art, then vanilla', t => {
  const dir = tmp(t), over = path.join(dir, 'over'); fs.mkdirSync(over);
  const r = createResolver({ load: () => null, overrideDir: over, packIcons: createPackIcons({ dirs: [{ dir: bundled }] }) });
  const look = JSON.stringify(cmd(1));
  assert.equal(r.resolve('coal', null, look).source, 'pack');
  assert.equal(r.resolve('coal', null, null), null);
  const v = 'c'.repeat(64); put(over, v + '.png', png('mine'));
  assert.equal(r.resolve('coal', v, look).source, 'custom');
});
test('ProjectE items found by core customItems: renamed paper and netherite gear get ProjectE art', t => {
  globalThis.TorikBotLib = { customItems: require(path.join(corePath, 'src/shared/custom-items')) };
  t.after(() => { delete globalThis.TorikBotLib; });
  const pe = id => ({ type: 'custom_data', data: { type: 'compound', value: { PublicBukkitValues: { type: 'compound', value: { 'projecte:projecte_id': { type: 'string', value: id } } } } } });
  const paper = { name: 'paper', customName: 'Red Matter', components: [pe('red_matter'), { type: 'custom_name', data: 'Red Matter' }] };
  const look = lookOf(paper);
  assert.equal(look.key, 'projecte:red_matter');
  const p = createPackIcons({ dirs: [{ dir: bundled }] });
  assert.deepEqual(p.resolve('paper', look).buffer, fs.readFileSync(path.join(bundled, 'projecte/assets/minecraft/textures/item/red.png')));
  const pick = lookOf({ name: 'netherite_pickaxe', components: [pe('red_matter_pickaxe')] });
  assert.deepEqual(p.resolve('netherite_pickaxe', pick).buffer, fs.readFileSync(path.join(bundled, 'projecte/assets/minecraft/textures/item/rm_tools/pickaxe.png')));
  const r = createResolver({ load: () => null, packIcons: p });
  assert.equal(r.resolve('paper', null, JSON.stringify(look)).source, 'pack');
  assert.equal(lookOf({ name: 'paper', components: [] }), null);
});
test('Oraxen item_model: the server pack art wins, else the ProjectE key draws bundled art', t => {
  globalThis.TorikBotLib = { customItems: require(path.join(corePath, 'src/shared/custom-items')) };
  t.after(() => { delete globalThis.TorikBotLib; });
  const look = { model: 'oraxen:dark_matter', key: 'projecte:dark_matter' };
  const dm = fs.readFileSync(path.join(bundled, 'projecte/assets/minecraft/textures/item/dark.png'));
  const without = createPackIcons({ dirs: [{ dir: bundled }] }).resolve('paper', look);
  assert.ok(without?.buffer); assert.equal(without.pack, 'projecte');
  const dir = tmp(t), root = path.join(dir, 'server-oraxen');
  put(root, 'assets/oraxen/items/dark_matter.json', { model: { type: 'model', model: 'oraxen:item/dark_matter' } });
  put(root, 'assets/oraxen/models/item/dark_matter.json', { parent: 'minecraft:item/generated', textures: { layer0: 'oraxen:item/dark_matter' } });
  put(root, 'assets/oraxen/textures/item/dark_matter.png', png('oraxen-dm'));
  const withPack = createPackIcons({ dirs: [{ dir }, { dir: bundled }] }).resolve('paper', look);
  assert.equal(withPack.buffer.subarray(8).toString(), 'oraxen-dm');
  assert.ok(dm.length);
});
test('pack capture saves the server pack once and skips bad answers', async t => {
  const dir = tmp(t); const prev = process.env.DB_PATH; process.env.DB_PATH = path.join(dir, 'storage.db');
  t.after(() => { if (prev === undefined) delete process.env.DB_PATH; else process.env.DB_PATH = prev; });
  const cap = require('../src/storage/pack-capture');
  const zip = makeZip({ 'assets/minecraft/items/a.json': {} });
  let calls = 0; const saved = [];
  const fetchImpl = async () => { calls++; return { ok: true, headers: new Map(), arrayBuffer: async () => zip }; };
  const f = await cap.download('https://packs.example/p.zip', null, { fetchImpl, onSaved: x => saved.push(x) });
  assert.ok(fs.existsSync(f)); assert.equal(path.dirname(f), path.join(dir, 'resource-packs'));
  await cap.download('https://packs.example/p.zip', null, { fetchImpl });
  assert.equal(calls, 1); assert.equal(saved.length, 1);
  assert.equal(await cap.download('file:///etc/passwd', null, { fetchImpl }), null);
  const bad = await cap.download('https://packs.example/q.zip', null, { fetchImpl: async () => ({ ok: true, headers: new Map(), arrayBuffer: async () => Buffer.from('<html>') }) });
  assert.equal(bad, null);
  // Hooks the raw packets of a connection.
  const handlers = {}; cap.watch({ _client: { on: (n, fn) => { handlers[n] = fn; } } }, {});
  assert.ok(handlers.add_resource_pack && handlers.resource_pack_send);
  // A bot on a VPN or proxy: only ever through that.
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('from this computer itself'); });
  const hooks = (bot, opts = {}) => { const on = {}; cap.watch({ ...bot, _client: { on: (n, fn) => { on[n] = fn; } } }, opts); return on; };
  assert.deepEqual(hooks({}, { hidden: true }), {}, 'an older core: left out');
  assert.deepEqual(hooks({ torikFetch: null }), {}, 'not over this connection');
  const asked = [], warned = [];
  hooks({ torikFetch: async url => { asked.push(url); throw new Error('the VPN is down'); } }, { hidden: true, log: (l, m) => warned.push(m) }).add_resource_pack({ url: 'https://packs.example/r.zip' });
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(asked, ['https://packs.example/r.zip']); assert.match(warned[0], /the VPN is down/);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});
test('a pack that a proxy refuses: every bot tries it once, and it is said once', async t => {
  const dir = tmp(t); const prev = process.env.DB_PATH; process.env.DB_PATH = path.join(dir, 'storage.db');
  t.after(() => { if (prev === undefined) delete process.env.DB_PATH; else process.env.DB_PATH = prev; });
  const cap = require('../src/storage/pack-capture'), zip = makeZip({ 'assets/minecraft/items/a.json': {} }), said = [], asked = [], direct = t.mock.method(globalThis, 'fetch', async () => { throw new Error('from this computer itself'); });
  const join = (id, works, url = 'https://packs.example/refused.zip') => { const on = {}; cap.watch({ _client: { on: (n, fn) => { on[n] = fn; } }, torikFetch: async () => { asked.push(id); await new Promise(r => setTimeout(r, 5)); if (!works) throw new Error("Proxy one doesn't allow this connection"); return { ok: true, headers: new Map(), arrayBuffer: async () => zip }; } },
    { id, hidden: true, log: (l, m) => said.push(m) }); on.add_resource_pack({ url }); };
  for (let k = 0; k < 3; k++) for (const id of [1, 2]) join(id, false);
  await new Promise(r => setTimeout(r, 60)); join(1, false); await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(asked, [1, 2]); assert.equal(said.length, 1); assert.match(said[0], /doesn't allow this connection/);
  join(3, true); join(4, true); await new Promise(r => setTimeout(r, 40));   // another bot's proxy does allow it
  assert.deepEqual(asked, [1, 2, 3]); assert.equal(said.length, 2); assert.match(said[1], /^Saved/);
  join(1, false, 'https://packs.example/other.zip'); await new Promise(r => setTimeout(r, 20)); assert.equal(asked.length, 4, 'a new pack is tried again');
  assert.equal(direct.mock.callCount(), 0);
});

const R = require('../src/storage/pack-render');
const solid = (w, h, at) => { const px = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set(at(x, y), (y * w + x) * 4); return { w, h, px }; };
const RED = [255, 0, 0, 255], BLUE = [0, 0, 255, 255], GREEN = [0, 255, 0, 255], NONE = [0, 0, 0, 0];
const dot = (img, x, y) => [...img.px.subarray((y * img.w + x) * 4, (y * img.w + x) * 4 + 4)];
test('png: palette, 2 bits and every filter read back; what is no picture gives null', () => {
  const img = solid(7, 5, (x, y) => [x * 30, y * 50, x * y, 255 - x]);
  const back = R.decode(R.encode(img)); assert.deepEqual([back.w, back.h, [...back.px]], [7, 5, [...img.px]]);
  const chunk = (n, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(n, 4, 'latin1'); d.copy(o, 8); return o; };
  const head = (w, h, depth, type) => { const b = Buffer.alloc(13); b.writeUInt32BE(w, 0); b.writeUInt32BE(h, 4); b[8] = depth; b[9] = type; return chunk('IHDR', b); };
  const file = (...c) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...c, chunk('IEND', Buffer.alloc(0))]);
  const pal = R.decode(file(head(3, 1, 2, 3), chunk('PLTE', Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9])), chunk('tRNS', Buffer.from([255, 0])), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 0b00011000])))));
  assert.deepEqual([...pal.px], [1, 2, 3, 255, 4, 5, 6, 0, 7, 8, 9, 255]);
  // left, up, average and Paeth on a 2 pixel wide grey picture, each row 10 20
  const grey = R.decode(file(head(2, 5, 8, 0), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 10, 20, 1, 10, 10, 2, 0, 0, 3, 5, 5, 4, 0, 0])))));
  assert.deepEqual([0, 1, 2, 3, 4].map(y => [dot(grey, 0, y)[0], dot(grey, 1, y)[0]]), Array(5).fill([10, 20]));
  assert.equal(R.decode(png('x')), null); assert.equal(R.decode(null), null);
});
test('an animated picture shows its first frame, layers lie on top of each other', t => {
  const dir = tmp(t), root = path.join(dir, 'pack'), tex = 'assets/a/textures/item/';
  const item = (n, textures) => { put(root, `assets/a/items/${n}.json`, { model: { type: 'model', model: `a:item/${n}` } }); put(root, `assets/a/models/item/${n}.json`, { parent: 'item/generated', textures }); };
  item('glow', { layer0: 'a:item/glow' }); item('two', { layer0: 'a:item/base', layer1: 'a:item/top' }); item('plain', { layer0: 'a:item/base' });
  put(root, tex + 'glow.png', R.encode(solid(4, 12, (x, y) => y < 4 ? RED : y < 8 ? BLUE : GREEN))); put(root, tex + 'glow.png.mcmeta', { animation: { frametime: 2, frames: [1, 0, 2] } });
  const base = R.encode(solid(4, 4, () => RED)); put(root, tex + 'base.png', base); put(root, tex + 'top.png', R.encode(solid(4, 4, x => x < 2 ? BLUE : NONE)));
  const p = createPackIcons({ dirs: [{ dir }] }), get = n => p.resolve('paper', { model: 'a:' + n }).buffer;
  const glow = R.decode(get('glow')); assert.deepEqual([glow.w, glow.h, dot(glow, 1, 1)], [4, 4, BLUE]);
  const two = R.decode(get('two')); assert.deepEqual([dot(two, 0, 0), dot(two, 3, 0)], [BLUE, RED]);
  assert.deepEqual(get('plain'), base, 'a simple picture is sent as it is');
});
test('a 3D model is drawn as in a slot: the front in place, turned as the pack says, vanilla textures too', t => {
  const dir = tmp(t), root = path.join(dir, 'pack');
  // the texture sheet: left half red, right half blue
  put(root, 'assets/a/textures/sheet.png', R.encode(solid(16, 16, x => x < 8 ? RED : BLUE)));
  const cube = { from: [4, 0, 4], to: [12, 8, 12], faces: { south: { uv: [0, 0, 16, 16], texture: '#0' }, north: { uv: [8, 0, 16, 16], texture: '#0' } } };
  const add = (n, m) => { put(root, `assets/a/items/${n}.json`, { model: { type: 'model', model: `a:${n}` } }); put(root, `assets/a/models/${n}.json`, m); };
  add('front', { gui_light: 'front', textures: { 0: 'a:sheet' }, elements: [cube] });
  add('back', { parent: 'a:front', display: { gui: { rotation: [0, 180, 0] } } });
  add('stone', { gui_light: 'front', textures: { 0: 'block/stone' }, elements: [cube] });
  add('odd', { textures: { 0: 'a:sheet' }, elements: [{ from: 'x', faces: { up: null } }] });
  const p = createPackIcons({ dirs: [{ dir }] }), get = (n, v) => R.decode(p.resolve('paper', { model: 'a:' + n }, v).buffer);
  const f = get('front'); assert.equal(f.w, 64);
  // x 4..12 of 16, the lower half of the slot
  assert.deepEqual([dot(f, 20, 50), dot(f, 44, 50), dot(f, 20, 20)[3], dot(f, 8, 50)[3]], [RED, BLUE, 0, 0]);
  assert.deepEqual(dot(get('back'), 20, 50), BLUE);
  assert.deepEqual(dot(get('stone', ref => ref === 'block/stone' ? R.encode(solid(16, 16, () => GREEN)) : null), 30, 50), GREEN);
  assert.equal(get('odd').w, 16, 'a model it cannot draw keeps the plain texture');
});
test('blocks of a newer version and pet eggs show their own vanilla picture', t => {
  const dir = tmp(t); for (const n of ['sandstone', 'sulfur', 'paper', 'chicken_spawn_egg']) put(dir, `textures/item/${n}.png`, png(n));
  const missing = [], r = createResolver({ load: v => ({ directory: dir, version: v }), packIcons: createPackIcons({ dirs: [] }), onMissing: n => missing.push(n) });
  const name = (id, look) => path.basename(r.resolve(id, null, look).file, '.png');
  assert.equal(name('sandstone', { cmd: { floats: [834], strings: ['minecraft:sulfur'], flags: [] } }), 'sulfur');
  assert.equal(name('paper', { model: 'minecraft:chicken_spawn_egg' }), 'chicken_spawn_egg');
  assert.equal(name('sandstone', { cmd: { floats: [1], strings: ['minecraft:cinnabar'], flags: [] } }), 'sandstone');
  assert.equal(name('sandstone', null), 'sandstone');
  assert.deepEqual(missing, ['cinnabar']);
});
