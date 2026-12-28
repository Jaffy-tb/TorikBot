const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custom-items-"));
process.env.TORIKBOT_DATA_DIR = dir;
const FILE = path.join(dir, "custom-items-learned.json"), MOD = require.resolve("../src/shared/custom-items");
const load = () => { delete require.cache[MOD]; return require(MOD); };
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const withId = (base, id, ns = "oraxen:id") => ({ name: base, count: 1, components: [{ type: "custom_data", data: { PublicBukkitValues: { [ns]: id } } }] });
const named = (base, n) => ({ name: base, count: 1, components: [{ type: "custom_name", data: n }] });

test("every key is found by its id, its Oraxen short id, its item_model and its name", () => {
  const ci = load();
  assert.equal(ci.keys().length, 26);
  for (const k of ci.keys()) {
    const id = ci.idOf(k), base = ci.baseOf(k), short = id.replace(/^red_matter_/, "rm_").replace(/^dark_matter_/, "dm_");
    assert.equal(ci.keyOf(withId(base, id, "projecte:projecte_id")), k);
    assert.equal(ci.keyOf(withId(base, short)), k);
    assert.equal(ci.keyOf({ name: base, components: [{ type: "item_model", data: `oraxen:${short}` }] }), k);
    for (const b of ci.basesOf(k)) assert.equal(ci.keyOf(named(b, ci.labelOf(k))), k);
    assert.equal(ci.keyOf(named("stone", ci.labelOf(k))), null);
  }
  assert.equal(ci.keyOf(named("netherite_pickaxe", "Red Matter Morning Star")), "projecte:red_matter_morningstar");
  assert.equal(ci.isKey("projecte:constructor"), false);
});
test("a model number alone is not an identity", () => {
  assert.equal(load().keyOf({ name: "diamond_sword", components: [{ type: "custom_model_data", data: { floats: [2], strings: ["2"] } }] }), null);
});
test("what earlier versions learned still counts", () => {
  const odd = { name: "netherite_hoe", components: [{ type: "item_model", data: "server:thing" }] };
  const sig = JSON.stringify(["server:thing", null, []]);
  fs.writeFileSync(FILE, JSON.stringify({ "projecte:red_matter_hoe": [{ name: "netherite_hoe", sig }], __builtIn: { "projecte:red_matter_hoe": { efficiency: 6 } } }));
  const ci = load();
  assert.equal(ci.keyOf(odd), "projecte:red_matter_hoe");
  assert.deepEqual(ci.builtIn("projecte:red_matter_hoe"), { efficiency: 6 });
  // a base this table doesn't list is remembered once an item with the id shows up, and survives a restart
  assert.deepEqual(ci.basesOf("projecte:red_matter"), ["paper"]);
  assert.equal(ci.keyOf(withId("clay_ball", "red_matter", "projecte:projecte_id")), "projecte:red_matter");
  assert.deepEqual(ci.basesOf("projecte:red_matter"), ["paper", "clay_ball"]);
  assert.equal(ci.baseOf("projecte:red_matter"), "paper");
  assert.equal(ci.keyOf(named("clay_ball", "Red Matter")), null);
  const again = load();
  assert.deepEqual(again.basesOf("projecte:red_matter"), ["paper", "clay_ball"]);
  assert.equal(again.keyOf(odd), "projecte:red_matter_hoe");
  assert.deepEqual(again.builtIn("projecte:red_matter_hoe"), { efficiency: 6 });
});
