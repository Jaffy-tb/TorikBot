const test = require("node:test");
const assert = require("node:assert");
const reg = require("minecraft-data")("26.1");
const recipes = require("../src/recipes");
const { craftStep } = require("../src/clicks");
const { fakeTable } = require("./helpers");

const stockOf = s => n => s[n] || 0;
const step = (p, result) => p.steps.find(s => s.result === result);

test("sticks accept any planks (merged wood variants)", () => {
  const g = recipes.recipesFor(reg).get("stick");
  assert.ok(g[0].cells[0].names.includes("oak_planks") && g[0].cells[0].names.includes("spruce_planks"));
});

test("plans intermediates from logs and takes only what is needed", () => {
  const p = recipes.plan(reg, [{ name: "chest", count: 2 }], stockOf({ oak_log: 10 }));
  assert.deepStrictEqual([...p.take], [["oak_log", 4]]);
  assert.strictEqual(p.missing.size, 0);
  assert.deepStrictEqual(p.steps.map(s => [s.result, s.times]), [["oak_planks", 4], ["chest", 2]]);
});

test("never takes the ordered item itself from storage", () => {
  const p = recipes.plan(reg, [{ name: "stick", count: 4 }], stockOf({ stick: 500, oak_planks: 10 }));
  assert.deepStrictEqual([...p.take], [["oak_planks", 2]]);
});

test("uses storage stock of intermediates before crafting them", () => {
  const p = recipes.plan(reg, [{ name: "iron_pickaxe", count: 1 }], stockOf({ iron_ingot: 3, stick: 2, oak_log: 5 }));
  assert.deepStrictEqual(new Map(p.take), new Map([["iron_ingot", 3], ["stick", 2]]));
  assert.deepStrictEqual(p.steps.map(s => s.result), ["iron_pickaxe"]);
});

test("reports what is missing in plain words", () => {
  const p = recipes.plan(reg, [{ name: "torch", count: 8 }], stockOf({ oak_planks: 8 }));
  assert.deepStrictEqual([...p.missing], [["coal", 2]]);
});

test("several orders share leftovers", () => {
  const p = recipes.plan(reg, [{ name: "stick", count: 2 }, { name: "stick", count: 2 }], stockOf({ oak_planks: 10 }));
  assert.deepStrictEqual([...p.take], [["oak_planks", 2]]);
});

test("no recipe → missing", () => {
  const p = recipes.plan(reg, [{ name: "dirt", count: 1 }], stockOf({}));
  assert.deepStrictEqual([...p.missing], [["dirt", 1]]);
});

async function runCraft({ ignore, seed, inv, item, count }) {
  const t = fakeTable(reg, { ignore, seed });
  let s = 10; for (const [n, c] of inv) t.put(s++, n, c);
  const p = recipes.plan(reg, [{ name: item, count }], n => inv.filter(([k]) => k === n).reduce((a, [, c]) => a + c, 0));
  assert.strictEqual(p.missing.size, 0, JSON.stringify([...p.missing]));
  for (const st of p.steps) await craftStep(t.bot, t.w, st, st.times, { delayMs: 0 });
  return { t, p };
}

test("crafts chests from logs through planks, exact amounts", async () => {
  const { t } = await runCraft({ ignore: 0, seed: 1, inv: [["oak_log", 4]], item: "chest", count: 2 });
  assert.strictEqual(t.count("chest"), 2);
  assert.strictEqual(t.count("oak_planks"), 0);
  assert.strictEqual(t.count("oak_log"), 0);
  assert.ok(t.w.slots.slice(1, 10).every(x => !x), "grid empty at the end");
});

test("crafts 64 sticks from one stack of planks (splits it across both cells)", async () => {
  const { t } = await runCraft({ ignore: 0, seed: 2, inv: [["oak_planks", 32]], item: "stick", count: 64 });
  assert.strictEqual(t.count("stick"), 64);
  assert.strictEqual(t.count("oak_planks"), 0);
});

test("mixes plank types for sticks", async () => {
  const { t } = await runCraft({ ignore: 0, seed: 3, inv: [["oak_planks", 3], ["spruce_planks", 5]], item: "stick", count: 16 });
  assert.strictEqual(t.count("stick"), 16);
});

for (let seed = 1; seed <= 25; seed++) {
  test(`server ignores 25% of clicks, seed ${seed}: still crafts exactly and loses nothing`, async () => {
    const { t } = await runCraft({ ignore: 0.25, seed, inv: [["oak_log", 3], ["iron_ingot", 6]], item: "iron_pickaxe", count: 2 });
    assert.strictEqual(t.count("iron_pickaxe"), 2);
    assert.strictEqual(t.count("iron_ingot"), 0);
    // 3 logs = 12 planks; 2 pickaxes need 4 sticks = 2 planks.
    assert.strictEqual(t.count("oak_planks"), 2);
    assert.strictEqual(t.count("oak_log"), 2);
    assert.ok(!t.w.selectedItem, "cursor empty");
  });
}

test("plain items only: a renamed stack is never put in the grid", async () => {
  const t = fakeTable(reg, {});
  t.put(10, "oak_planks", 2, { customName: "seek" });
  const p = recipes.plan(reg, [{ name: "stick", count: 4 }], () => 2);
  await assert.rejects(craftStep(t.bot, t.w, p.steps[0], 1, { delayMs: 0 }), /ran out/);
  assert.strictEqual(t.count("oak_planks"), 2);
});

test("round sizing: fits the inventory and storage", () => {
  const { createWorker } = require("../src/worker");
  const w = createWorker({ store: {}, botOf: () => null, botName: () => "" });
  const r = w.sizeRound(reg, "chest", 100, stockOf({ oak_planks: 10000 }), 10);
  assert.ok(r.count > 0 && r.count < 100);
  assert.ok(recipes.slotsNeeded(reg, r.plan) <= 10);
  const r2 = w.sizeRound(reg, "chest", 100, stockOf({ oak_planks: 24 }), 30);
  assert.strictEqual(r2.count, 3);
  const r3 = w.sizeRound(reg, "chest", 5, stockOf({}), 30);
  assert.strictEqual(r3.count, 0); assert.strictEqual(r3.reason, "missing");
});

test("rules.evaluate: craft-all keeps the reserve; keep-in-stock fills the gap; off rules do nothing", () => {
  const rules = require("../src/rules");
  const all = rules.evaluate(reg, { type: "all", output: "diamond_block", keep: 640, enabled: true }, { stock: stockOf({ diamond: 45000 }), totals: () => 0 });
  assert.strictEqual(all.count, 2000, "capped per order");
  assert.deepStrictEqual(all.reserve, { diamond: 640 });
  const tail = rules.evaluate(reg, { type: "all", output: "diamond_block", keep: 640, enabled: true }, { stock: stockOf({ diamond: 700 }), totals: () => 0 });
  assert.strictEqual(tail.count, 6);
  const keep = rules.evaluate(reg, { type: "keep", output: "torch", target: 64, enabled: true }, { stock: stockOf({ coal: 100, stick: 100 }), totals: n => n === "torch" ? 40 : 0 });
  assert.strictEqual(keep.count, 24);
  assert.strictEqual(rules.evaluate(reg, { type: "keep", output: "torch", target: 64, enabled: false }, { stock: () => 999, totals: () => 0 }).count, 0);
});

test("short of leather: asks for leather itself, and still uses rabbit hide that is there", () => {
  const p = recipes.plan(reg, [{ name: "book", count: 12 }], stockOf({ paper: 64, leather: 2 }));
  assert.deepStrictEqual([...p.missing], [["leather", 10]]);
  const h = recipes.plan(reg, [{ name: "book", count: 2 }], stockOf({ paper: 64, rabbit_hide: 8 }));
  assert.strictEqual(h.missing.size, 0); assert.strictEqual(h.take.get("rabbit_hide"), 8);
});
// The owner: an anvil order said "Waiting for Iron Nugget 0/2484"; then "do same with gold".
test("short of ingots: asks for the ingot itself, never for nuggets", () => {
  const p = recipes.plan(reg, [{ name: "anvil", count: 16 }], stockOf({ iron_ingot: 100, iron_block: 10 }));
  assert.ok(!p.missing.has("iron_nugget"), [...p.missing].join());
  assert.deepStrictEqual([...p.missing.keys()], ["iron_ingot"]);
  assert.strictEqual(p.missing.get("iron_ingot") + 100 + 90, 16 * 31);
  const g = recipes.plan(reg, [{ name: "clock", count: 2 }], stockOf({ redstone: 2, gold_ingot: 3 }));
  assert.deepStrictEqual([...g.missing], [["gold_ingot", 5]]);
  const e = recipes.plan(reg, [{ name: "golden_carrot", count: 4 }], stockOf({ carrot: 4 }));
  assert.ok(!e.missing.has("gold_nugget") || e.missing.size === 1, [...e.missing].join());
});

test("nuggets and blocks in stock are still used for ingots", () => {
  const p = recipes.plan(reg, [{ name: "anvil", count: 1 }], stockOf({ iron_nugget: 300 }));
  assert.strictEqual(p.missing.size, 0, [...p.missing].join());
  const b = recipes.plan(reg, [{ name: "clock", count: 1 }], stockOf({ redstone: 1, gold_block: 1 }));
  assert.strictEqual(b.missing.size, 0);
  assert.deepStrictEqual(new Map(b.take), new Map([["redstone", 1], ["gold_block", 1]]));
});

test("a controller-smeltable item is reported as itself", () => {
  const p = recipes.plan(reg, [{ name: "iron_bars", count: 16 }], stockOf({}), { obtainable: n => n === "iron_ingot" });
  assert.deepStrictEqual([...p.missing], [["iron_ingot", 6]]);
});
