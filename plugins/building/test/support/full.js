// node test/support/full.js: a crew that got stuck with full bags. storage room shut with some unnamed chests, everybody's bag full, one starving, others carry cooked meat. No animals.
const { Vec3 } = require("vec3"), path = require("node:path"), HERE = process.env.PLUGIN || path.join(__dirname, "../..");
const { setup } = require(path.join(HERE, "test/support/crew")), { addBenches } = require(path.join(HERE, "test/support/benches")), plugin = require(HERE), hand = require(path.join(HERE, "src/handmade")), planner = require(path.join(HERE, "src/planner"));
const ownS = require(path.join(HERE, "../storage/src/plugin/own-storages"));
(async () => {
  const box = new Map(), lib = globalThis.TorikBotLib, C = lib.trade.chests, I = lib.trade.inventory; let chest = null, t;
  const own = { stock: n => box.get(n) || 0, sources: n => box.get(n) ? [{ count: box.get(n), chest }] : [], refresh: async () => {}, dropoffChest: () => chest };
  t = await setup({ size: 10, others: { storages: { of: () => chest ? own : null }, gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { const b = t.live.get(id); await t.wait(3000); const got = b.inventory.emptySlotCount() ? t.w.give(b.username, q.item, Math.min(64, q.count)) : 0; return { ok: got >= q.count, got, message: "" }; } } } });
  plugin._handmade?.(hand); addBenches(t.w, null, { ms: 30 }); hand._test.fast(30);
  C.takeFromNetwork = async (bot, q) => { const got = t.w.give(bot.username, q.item, Math.min(q.need, box.get(q.item) || 0)); box.set(q.item, (box.get(q.item) || 0) - got); await t.wait(150); return { got, problems: [] }; };
  C.useChest = async (bot, p, o, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); n += i.count; } await t.wait(200); return n; };
  const all = Array.from({ length: 6 }, () => t.add()), S = new Vec3(3.5, 65, 3.5);
  for (const [k, b] of all.entries()) { await t.enter(b.id, S.offset(k % 3, 0, Math.floor(k / 3)), "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; }
  const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "storage" }, { type: "furnace" }, { type: "workshop" }, { type: "bedroom" }, { type: "anvil" }], site: "end", floors: 3 } }), bid = r0.out.result.id;
  await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: 1 });
  const view = async () => (await t.view()).builds.find(b => b.id === bid), b = await view(), bp = planner.build(b.plan, t.w.registry).rotated(b.turn), rooms = t.shared.building.rooms(bid), st = rooms.find(r => r.type === "storage"), o = bp.middle ? { x: b.at.x - bp.middle.x, y: b.at.y - bp.middle.y, z: b.at.z - bp.middle.z } : { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z }; let c = 0, frames = 0;
  // the room as planned but for its chests: only ten in the middle of it stand
  for (let y = st.box.y1; y <= st.box.y2; y++) for (let z = st.box.z1; z <= st.box.z2; z++) for (let x = st.box.x1; x <= st.box.x2; x++) { const w = bp.get(x - o.x, y - o.y, z - o.z); if (!w) continue; if (w.name === "chest") { const me = st.chests.find(q => q.x === x && q.y === y && q.z === z); if (me?.role !== "storage" || c >= 10) continue; c++; } else if (/torch|slab/.test(w.name) && y > st.box.y1 && y < st.box.y2) continue; frames++; t.w.set(x, y, z, w.name, w.props); }
  for (const [k, x] of all.entries()) for (const [n, m] of [["diamond_pickaxe", 1], ...(k ? [["cooked_beef", 60]] : [["oak_fence", 1]]), ["oak_planks", 6 * 64], ["cobbled_deepslate_slab", 20 * 64], ["cobbled_deepslate", 8 * 64]]) t.w.give(x.name, n, m);
  const bar = { food: 0, hp: 1 }, bot = t.live.get(1), eat = setInterval(() => { t.w.players.get(all[0].name).c.write("update_health", { health: bar.hp, food: bar.food, foodSaturation: 0 }); }, 500), meat = () => bot.inventory.items().filter(i => /beef/.test(i.name)).reduce((s, i) => s + i.count, 0);
  t.shared.autoeat = { switchOn() {}, isFood: i => /beef/.test(i.name), eatNow: async b => { if (b !== bot || !meat() || bar.food >= 20) return null; t.w.take(b.username, "cooked_beef", 1); bar.food = Math.min(20, bar.food + 8); bar.hp = 12; return "x"; } };
  const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: all.slice(1).map(b => b.id), count: 0, homesHere: true, agreed: true }); if (r.code !== 200) throw new Error(r.out.error); const t0 = Date.now(); let readyAt = null;
  const done0 = (await view()).progress?.done; for (let k = 0; Date.now() - t0 < 240000; k++) {
    await t.wait(2000); const q = t.shared.building.rooms(bid).find(r => r.type === "storage");
    if (!chest && (q.ready || q.done)) { const l = ownS.roles(ownS.pairs(q.done ? q.chests : q.standing), q.door); chest = { id: 1, ...l[0] }; readyAt = Math.round((Date.now() - t0) / 1000); console.log(`ready after ${readyAt} s with ${q.standing?.length} chests`); }
    if (k % 7 === 0) console.log(Math.round((Date.now() - t0) / 1000), (await view()).progress?.done, "free", all.map(x => t.live.get(x.id).inventory.emptySlotCount()).join(","), "food", bar.food, "meat", meat(), (await t.view()).bots.map(x => x.work && `${x.work.status}: ${String(x.work.detail).slice(0, 40)}`).join(" | "));
  }
  console.log(done0, c, JSON.stringify([...box]), t.said.filter(x => /rtp/.test(x)).length, "rtp"); console.log(t.logs.slice(-60).join("\n")); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
