const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const { current, live } = require("../src/shared/trade/villagers");

test("a villager sent again with a new entity id (RealisticVillagers skin change) is found at its spot", async () => {
  const old = { id: 5, type: "player", username: "Bob", position: new Vec3(10, 64, 3), isValid: false };
  const again = { id: 9, type: "player", username: "Bob", position: new Vec3(10.2, 64, 3.1), isValid: true };
  const far = { id: 11, name: "villager", position: new Vec3(20, 64, 3), isValid: true };
  const bot = { entity: { position: new Vec3(0, 64, 0) }, username: "me", players: {}, entities: { 9: again, 11: far } };
  assert.equal(current(bot, old), again);
  const valid = { id: 1, name: "villager", position: new Vec3(0, 0, 0) };
  assert.equal(current(bot, valid), valid, "a live entity stays as it is");
  const gone = { id: 6, name: "villager", position: new Vec3(40, 64, 3), isValid: false };
  assert.equal(await live(bot, gone, 300), null, "nothing at its spot: really gone");
  // It comes back a moment later.
  setTimeout(() => { bot.entities[12] = { id: 12, name: "villager", position: new Vec3(40, 64, 3.5) }; }, 100);
  assert.equal((await live(bot, gone, 2000))?.id, 12);
});

test("while a villager is sent again, the one next door isn't taken for it", async () => {
  const old = { id: 5, type: "player", username: "Bob", position: new Vec3(10, 64, 3), isValid: false }, next = { id: 6, name: "villager", position: new Vec3(12, 64, 3), isValid: true };
  const bot = { entity: { position: new Vec3(8, 64, 0) }, username: "me", players: {}, entities: { 6: next } };
  setTimeout(() => { bot.entities[5] = { id: 5, type: "player", username: "Bob", position: new Vec3(10, 64, 3) }; }, 400);
  assert.equal((await live(bot, old, 2000))?.id, 5); assert.equal((await live(bot, { ...old, id: 7, position: new Vec3(13.5, 64, 3) }, 600))?.id, 6, "nobody came back: one that walked a few steps");
});
