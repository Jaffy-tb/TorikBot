const test = require("node:test"), assert = require("node:assert");
const Z = require("../src/zones");
test("box pads and extends height", () => {
  const b = Z.box({ corner1: { x: 0, y: 64, z: 0 }, corner2: { x: 10, y: 64, z: -5 }, pad: 2 });
  assert.deepEqual([b.x1, b.x2, b.y1, b.y2, b.z1, b.z2], [-2, 12, 61, 70, -7, 2]);
});
test("missing corner is no zone", () => assert.equal(Z.box({ corner1: { x: 0, y: 0, z: 0 } }), null));
test("rules: cost inside, zero outside, exempt bots free", () => {
  const b = Z.box({ min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 5, z: 5 }, below: 0, above: 0 });
  const r = Z.rules({ zones: () => [b], cost: 60 });
  assert.equal(r.step({ position: { x: 1, y: 1, z: 1 } }), 60);
  assert.equal(r.step({ position: { x: 9, y: 1, z: 1 } }), 0);
  assert.equal(r.edit({ position: { x: 1, y: 1, z: 1 } }), Infinity);
  assert.equal(r.step({}), 0);
  const e = Z.rules({ zones: () => [b], exempt: () => true });
  assert.equal(e.step({ position: { x: 1, y: 1, z: 1 } }), 0);
});
test("noEdit: walking free, no digging or placing", () => {
  const b = Z.box({ kind: "noEdit", min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 5, z: 5 }, below: 0, above: 0 });
  const r = Z.rules({ zones: () => [b] });
  assert.equal(r.step({ position: { x: 1, y: 1, z: 1 } }), 0);
  assert.equal(r.edit({ position: { x: 1, y: 1, z: 1 } }), Infinity);
  assert.equal(r.active({ x: 1, y: 1, z: 1 }), null);
});
test("other plugins can ask which box a place is in; a farm bot's own farm isn't one for it", () => {
  const was = globalThis.TorikBotShared; globalThis.TorikBotShared = { farming: { isFarming: id => id === 7 } };
  try {
    const kept = { zones_config: { list: [{ name: "Halls", min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 5, z: 5 }, below: 0, above: 0 }] }, farming_farms: { list: [{ id: 1, name: "Field", corner1: { x: 20, y: 60, z: 20 }, corner2: { x: 25, y: 60, z: 25 } }] } };
    require("..").init({ db: { prepare: () => ({ get: k => kept[k] && { value: JSON.stringify(kept[k]) } }) }, bots: { onConnect() {} }, http: { get() {}, put() {} } });
    const { zones } = globalThis.TorikBotShared;
    assert.equal(zones.boxes().length, 2); assert.equal(zones.at({ x: 1, y: 1, z: 1 }).name, "Halls"); assert.equal(zones.at({ x: 9, y: 1, z: 1 }), null);
    assert.equal(zones.at({ x: 22, y: 60, z: 22 }, 3).name, "Field"); assert.equal(zones.at({ x: 22, y: 60, z: 22 }, 7), null);
  } finally { globalThis.TorikBotShared = was; }
});
