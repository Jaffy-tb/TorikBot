"use strict";
// rc.175: looking for a dropped item asked every other entity for its old "objectType", and Minecraft's library
// printed an error with a stack for each one (201 at once in one report).
const { test } = require("node:test"), assert = require("node:assert/strict"), { Vec3 } = require("vec3");
const { pickUpNearby } = require("../src/shared/anvil");
const registry = require("prismarine-registry")("1.21.4"), Entity = require("prismarine-entity")(registry), Item = require("prismarine-item")(registry);
test("only dropped items are looked at, without a warning for the other entities", async () => {
  const make = (id, name, x) => Object.assign(new Entity(id), { name, displayName: name, position: new Vec3(x, 12, 0) });
  const lying = make(3, "item", 4); lying.metadata[registry.supportFeature("metadataIxOfItem")] = Item.toNotch(new Item(registry.itemsByName.iron_sword.id, 1));
  const far = make(4, "item", 12), me = make(1, "player", 0), bot = { entity: me, entities: { 1: me, 2: make(2, "cow", 2), 3: lying, 4: far } };
  const said = [], trace = console.trace, went = []; console.trace = t => said.push(t);
  try { assert.equal(await pickUpNearby(bot, { goals: { GoalBlock: class { constructor(x) { this.x = x; } } }, walk: async g => { went.push(g.x); }, match: i => i.name === "iron_sword" }), 1); }
  finally { console.trace = trace; }
  assert.deepEqual(went, [4]); assert.deepEqual(said, []);
});
