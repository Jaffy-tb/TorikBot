const test = require("node:test"), assert = require("node:assert");
const os = require("os"), fs = require("fs"), path = require("path");
process.env.TORIKBOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tb-bi-"));
const ci = require("../src/shared/custom-items");
const tool = (t, ench) => ({ name: `netherite_${t}`, count: 1, components: [
  { type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": `rm_${t}` } } },
  { type: "item_model", data: `oraxen:rm_${t}` },
  { type: "enchantments", data: { levels: ench } }] });

test("red matter pickaxe with its own Efficiency VI is still fresh gear", () => {
  const k = "projecte:red_matter_pickaxe";
  assert.equal(ci.keyOf(tool("pickaxe", { "minecraft:efficiency": 6 })), k);
  assert.ok(ci.matches(tool("pickaxe", { "minecraft:efficiency": 6 }), k));
  assert.ok(!ci.matches(tool("pickaxe", { "minecraft:efficiency": 6, "minecraft:fortune": 3 }), k));
  assert.ok(!ci.matches(tool("pickaxe", { "minecraft:efficiency": 10 }), k));
  assert.ok(ci.isBuiltIn(k, "Efficiency", 6));
});
test("crafting learns built-in enchantments of other pieces", () => {
  const k = "projecte:red_matter_hoe", hoe = tool("hoe", { "minecraft:efficiency": 6 });
  assert.ok(!ci.matches(hoe, k));
  ci.learnBuiltIn(k, hoe);
  assert.ok(ci.matches(hoe, k));
  assert.deepEqual(ci.builtIn(k), { efficiency: 6 });
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.TORIKBOT_DATA_DIR, "custom-items-learned.json"), "utf8"));
  assert.deepEqual(saved.__builtIn[k], { efficiency: 6 });
});

// The owner: crafting kept making red matter pickaxes. Network items name enchantments by number
// ({ id: 8, level: 6 }); without the registry it read "#8: 6", not Efficiency VI.
test("network enchantment numbers are read through the bot's registry", () => {
  const reg = { enchantments: { 8: { id: 8, name: "efficiency" } } };
  const it = { name: "netherite_pickaxe", count: 1, components: [
    { type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "rm_pickaxe" } } },
    { type: "enchantments", data: { enchantments: [{ id: 8, level: 6 }], showTooltip: true } }] };
  ci.setRegistry(reg);
  assert.deepEqual(ci.rawEnchants(it), { efficiency: 6 });
  assert.ok(ci.matches(it, "projecte:red_matter_pickaxe"));
});
