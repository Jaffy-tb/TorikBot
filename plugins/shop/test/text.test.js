const test = require("node:test"), assert = require("node:assert");
const { plain, describe } = require("../src/text");
test("nbt name", () => {
  const n = { type: "compound", value: { extra: { type: "list", value: { type: "compound", value: [{ "": { type: "string", value: "x " } }, { text: { type: "string", value: "Mob Drops" } }] } }, text: { type: "string", value: "" } } };
  assert.strictEqual(plain(n).trim(), "x Mob Drops");
});
test("json title", () => {
  assert.strictEqual(plain({ json: { extra: [{ color: "black", text: "marketplace" }], text: "  " }, text: "  " }).trim(), "marketplace");
});
test("describe skips panes", () => {
  const w = { inventoryStart: 2, title: "t", slots: [{ name: "gray_stained_glass_pane" }, { name: "leather", count: 1, displayName: "Leather", components: [{ type: "lore", data: ["Buy: $5"] }] }] };
  const d = describe(w);
  assert.deepStrictEqual(d.slots, [{ slot: 1, name: "leather", count: 1, label: "Leather", lore: ["Buy: $5"] }]);
});
