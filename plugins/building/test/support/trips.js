// A crew that starts with empty bags and has to fetch everything itself, over a long run:
//   node test/support/trips.js [bots] [seconds] [store: 0, 1 or room] [gear: 0 or 1] [rooms as JSON]
// Mining is a stand-in that takes time and brings rock along nobody asked for. Making, walking, laying and all decisions are real.
// WHY=1 lists the pieces of work and what ended them.
// FULL=1: every bot starts with a full bag of slabs, planks and deepslate.
// Prints how far the base got every minute, the steps an hour, and everything thrown away with how much of it the plan still took.
const path = require("node:path"), HERE = process.env.PLUGIN || path.join(__dirname, "../.."), { Vec3 } = require("vec3");
const { setup } = require(path.join(HERE, "test/support/crew")), { addBenches } = require(path.join(HERE, "test/support/benches")), plugin = require(HERE), hand = require(path.join(HERE, "src/handmade"));
const [bots = 6, seconds = 600, store = "room", gear = 0, rooms = '[{"type":"storage"},{"type":"furnace"},{"type":"workshop"},{"type":"bedroom"},{"type":"anvil"},{"type":"breeder"}]'] = process.argv.slice(2);
const EACH = Number(process.env.EACH || 60), RISK = Number(process.env.RISK || 0), SITE = new Vec3(3.5, 65, 3.5);   // ms for each thing mined; how often a /home fails
(async () => {
  let t = null, bid = null; const lib = globalThis.TorikBotLib, C = lib.trade.chests, I = lib.trade.inventory, box = new Map(), mined = new Map(), thrown = new Map(), lost = new Map(), add = (m, n, c) => m.set(n, (m.get(n) || 0) + c);
  const ready = () => store === "1" || store === "room" && !!t.shared.building?.rooms().some(r => r.type === "storage" && (r.done || r.ready)), chest = { id: 1, x: 3, y: 65, z: 3 };
  const own = { stock: n => box.get(n) || 0, sources: n => box.get(n) ? [{ count: box.get(n), chest }] : [], refresh: async () => {}, dropoffChest: () => ready() ? chest : null };
  t = await setup({ size: 8, others: { storages: { of: () => own }, gathering: { canGather: () => true, cancelCollect(id) { cut.add(id); }, collect: async (id, q) => {
    const b = t.live.get(id); cut.delete(id); let got = 0; await t.wait(1500);
    while (got < q.count && b.entity && !cut.has(id)) { const n = Math.min(16, q.count - got); await t.wait(n * EACH); if (b.inventory.emptySlotCount() < 1) return { ok: false, got, message: "inventory full" }; const g = t.w.give(b.username, q.item, n); if (!g) return { ok: false, got, message: "inventory full" }; got += g; add(mined, q.item, g); if (/deepslate|diamond|raw_|coal/.test(q.item) && Math.random() < 0.3) t.w.give(b.username, ["tuff", "cobbled_deepslate", "gravel"][Math.floor(Math.random() * 3)], 12); }
    return { ok: got >= q.count, got, message: "" };
  } } } }); const cut = new Set();
  plugin._handmade?.(hand); addBenches(t.w, null, { ms: 30 }); hand._test.fast(30);
  C.takeFromNetwork = async (bot, q) => { const got = t.w.give(bot.username, q.item, Math.min(q.need, box.get(q.item) || 0)); add(box, q.item, -got); await t.wait(150); return { got, problems: [] }; };
  C.useChest = async (bot, p, o, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); add(box, i.name, i.count); n += i.count; } await t.wait(200); return n; };
  const all = Array.from({ length: Number(bots) }, () => t.add()), view = async () => (await t.view()).builds.find(b => b.id === bid);
  for (const [k, b] of all.entries()) {
    await t.enter(b.id, SITE.offset(k % 3, 0, Math.floor(k / 3)), "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" };
    for (const [n, c] of gear === "1" ? [["iron_pickaxe", 1], ["bread", 64]] : [["diamond_pickaxe", 1], ["diamond_shovel", 1], ["diamond_axe", 1], ["diamond_sword", 1], ["bread", 64]]) t.w.give(b.username, n, c);
    if (process.env.FULL) for (const [n, c] of [["oak_planks", 384], ["cobbled_deepslate_slab", 1280], ["cobbled_deepslate", 320]]) t.w.give(b.username, n, c);   // a full bag from the start
    const bot = t.live.get(b.id), toss = bot.tossStack.bind(bot); bot.tossStack = async i => { add(thrown, i.name, i.count); const need = open(i.name); if (need > 0) add(lost, i.name, Math.min(need, i.count)); return toss(i); };
  }
  let bp = null, o = null;   // how many of a thing the plan still takes, by what stands in the test world
  const open = n => { let c = 0; if (bp) for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i] && bp.palette[bp.cells[i]].name === n) { const p = bp.xyz(i); if (t.w.at(p.x + o.x, p.y + o.y, p.z + o.z).name !== n) c++; } return c; };
  if (RISK) setInterval(() => { for (const b of all) if (Math.random() < RISK) t.deaf[b.name] = 1; }, 5000).unref();
  const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: JSON.parse(rooms), site: "end", floors: 3 } }); if (!r0.out.result) throw new Error(JSON.stringify(r0.out)); bid = r0.out.result.id;
  await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: gear === "1" }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: 1 });
  { const b = await view(); bp = require(path.join(HERE, "src/planner")).build(b.plan, t.w.registry); const m = bp.middle; o = m && b.at.middle ? null : { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z }; }
  const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: all.slice(1).map(b => b.id), count: 0, homesHere: true, agreed: true }); if (r.code !== 200) throw new Error(r.out.error);
  const t0 = Date.now(), done = async () => { const p = (await view())?.progress || {}; return p.done || 0; }, first = await done(); let mid = null; const ended = new Map();
  for (let m = 0; Date.now() - t0 < seconds * 1000; m++) {
    await t.wait(30000); const v = await t.view(), n = await done(), s = (Date.now() - t0) / 1000; if (!mid && s > seconds / 2) mid = { n, s };
    for (const x of (await t.call("get", "/building/builds/:bid/tasks", { bid })).out.bots) for (const w of x.before) ended.set(`${x.id} ${w.at}`, { id: x.id, ...w });
    console.log(`${Math.round(s)} s: ${n} of ${(await view())?.progress?.total}; ${v.bots.filter(b => b.work).map(b => `${b.work.status}: ${String(b.work.detail).slice(0, 44)}`).join(" | ")}`); if ((await view())?.done) break;
  }
  const n = await done(), s = (Date.now() - t0) / 1000, top = m => Object.fromEntries([...m].filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 14));
  console.log(JSON.stringify({ steps: n - first, perHour: Math.round((n - first) / s * 3600), secondHalf: mid && Math.round((n - mid.n) / (s - mid.s) * 3600), thrown: top(thrown), thrownThoughNeeded: top(lost), mined: top(mined), store: top(box), bags: top(all.reduce((m, b) => { for (const i of t.live.get(b.id).inventory.items()) add(m, i.name, i.count); return m; }, new Map())), rtp: t.said.filter(x => /\/rtp/.test(x)).length, home: t.said.filter(x => /\/home$/.test(x)).length }, null, 1));
  // Short pieces of work and what ended them.
  if (process.env.WHY) { const g = new Map(); for (const w of ended.values()) { const k = `${w.text.replace(/[\d,]+ ?/g, "").replace(/the .*/, "a room")} -> ${w.why}${w.note ? ` (${String(w.note).replace(/[\d,]+ ?/g, "")})` : ""}`, x = g.get(k) || g.set(k, { times: 0, blocks: 0, s: 0, short: 0 }).get(k); x.times++; x.blocks += w.n || 0; x.s += Math.round((w.end - w.at) / 1000); if (w.end - w.at < 20000) x.short++; } for (const [k, x] of [...g].sort((a, b) => b[1].times - a[1].times).slice(0, 30)) console.log(JSON.stringify(x), k); }
  if (process.env.LOGS) console.log(t.logs.slice(-Number(process.env.LOGS)).join("\n")); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
