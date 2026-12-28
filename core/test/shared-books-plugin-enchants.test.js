// The owner (core rc.58): SuperEnchants keeps its enchantments in the item's plugin data. His
// Critical I book: custom_data PublicBukkitValues {"superenchants:enchantments":
// {"superenchants:critical": 1, "superenchants:lore_count": 1}}, lore "Critical".
const test = require("node:test");
const assert = require("node:assert");
const B = require("../src/shared/trade/books");

test("storedEnchants reads SuperEnchants plugin data (network NBT and plain)", () => {
  const n = B.enchantNamer([]);
  const nbt = { name: "enchanted_book", count: 1, components: [{ type: "item_model", data: "oraxen:sebook_critical" },
    { type: "custom_data", data: { type: "compound", name: "", value: { PublicBukkitValues: { type: "compound", value: { "superenchants:enchantments": { type: "compound", value: { "superenchants:critical": { type: "int", value: 1 }, "superenchants:lore_count": { type: "int", value: 1 } } } } } } } }] };
  assert.deepStrictEqual(B.storedEnchants(nbt, n).map(e => [e.name, e.level]), [["Critical", 1]]);
  const sword = { name: "netherite_sword", count: 1, components: [
    { type: "enchantments", data: { enchantments: [{ id: "sharpness", level: 5 }] } },
    { type: "custom_data", data: { PublicBukkitValues: { "superenchants:enchantments": { "superenchants:critical": 3, "superenchants:blindness": 2 } } } }] };
  assert.deepStrictEqual(B.storedEnchants(sword, n).map(e => `${e.name} ${e.level}`).sort(), ["Blindness 2", "Critical 3", "Sharpness 5"]);
  assert.deepStrictEqual(B.storedEnchants({ name: "enchanted_book", components: [] }, n), []);
});
