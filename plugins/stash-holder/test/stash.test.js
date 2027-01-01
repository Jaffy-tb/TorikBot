const test = require("node:test"), assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/world"), { loadPlugin, until } = require("./support/plugin");
const HERE = new Vec3(40, 65, 40);   // where the owner stands: the stash
const visible = s => JSON.stringify(s);

// A stash with a chest, a double chest, a barrel and a shulker box full of diamonds.
async function stash(t, { build = () => {}, call = true, stashOptions = {}, ...opts } = {}) {
  const w = await createWorld();
  w.a = w.chest(44, 65, 40, [["cobblestone", 64], ["cobblestone", 30], ["diamond", 10]], { title: "Rocks" });
  w.b = w.double(40, 65, 44, [["iron_ingot", 64], null, w.box(w.item("diamond", 64), w.item("diamond", 20))].map(x => x || w.item("stick", 1)));
  w.c = w.chest(36, 65, 40, [["bread", 5]], { block: "barrel", title: "Barrel" });
  build(w); w.figure("Boss", HERE);
  const p = loadPlugin(w, opts); t.after(() => p.close()); p.w = w;
  if (call) {
    await p.call("POST", "/stash-holder/stashes", { name: "Hideout", botId: 1, ...stashOptions });
    await p.phase("waiting"); w.pull("Boss", "Keeper"); const s = await p.idle(); assert.equal(s.last.ok, true, s.last.message);
    assert.equal(p.on.has(1), false, "logged off"); w.log.chat.length = 0; w.log.opened = 0;
    if (opts.away !== false) w.hide("Boss");
  }
  return p;
}
const count = (slots, name) => slots.reduce((n, i) => n + (i?.name === name ? i.count : 0), 0);
const diamond = async p => (await p.items("diamond")).find(i => i.item_name === "diamond");

test("a bot is called to a stash, lists every chest and logs off there", async t => {
  const p = await stash(t, { call: false }), w = p.w;
  await assert.rejects(p.call("POST", "/stash-holder/stashes", { name: "100 64 200", botId: 1 }), /coordinates/);
  await p.call("POST", "/stash-holder/stashes", { name: "Hideout", botId: 1 });
  await p.phase("waiting");
  w.pull("Mallory", "Keeper"); w.figure("Mallory", new Vec3(-30, 65, -30)); await new Promise(r => setTimeout(r, 800));
  assert.deepEqual(w.log.chat, [], "nobody else's request is accepted"); w.hide("Mallory");
  w.pull("Boss", "Keeper"); const s = await p.idle();
  assert.equal(s.last.ok, true, s.last.message); assert.equal(s.chests, 3); assert.equal(s.unread, 0); assert.ok(!s.trip);
  assert.deepEqual(w.log.chat, ["Keeper: /tpaccept Boss"]); assert.equal(p.on.has(1), false); assert.deepEqual(p.left, [1]);
  assert.equal(p.stayOuts[0](1), true); assert.equal(p.shared.jobs["stash-holder"].has(1), true);
  const d = await diamond(p); assert.deepEqual([d.total, d.loose, d.boxed, d.stashes[0].name], [94, 10, 84, "Hideout"]);
  assert.equal((await p.items("iron ingot"))[0].total, 64); assert.equal((await p.items("nothing like it")).length, 0);
  const pos = w.player("Keeper").pos; assert.ok(pos.distanceTo(HERE) <= 4, `stands at the stash: ${pos}`);
  assert.ok(!/\b(36|40|41|44), ?65, ?(40|44)\b|"x"/.test(visible(p.logs) + visible(await p.call("GET", "/stash-holder")) + visible(await p.call("GET", "/stash-holder/stashes/1"))), "no coordinates outside /place");
  assert.equal((await p.call("GET", "/stash-holder/stashes/1/place")).chests.length, 3);
  assert.equal(p.places[0]().length, 1);
});

test("it logs on, takes the exact amount, waits for its owner and hands it over", async t => {
  const p = await stash(t), w = p.w, d = await diamond(p), rock = (await p.items("cobblestone"))[0];
  await p.call("POST", "/stash-holder/requests", { stashId: 1, to: "me", items: [{ fingerprint: d.fingerprint, quantity: 7 }, { fingerprint: rock.fingerprint, quantity: 70 }] });
  await p.phase("handover"); assert.equal(count(w.player("Keeper").slots, "diamond"), 7);
  w.come("Mallory", "Keeper"); await new Promise(r => setTimeout(r, 500)); assert.deepEqual(w.log.chat, []);
  w.come("Boss", "Keeper"); const s = await p.idle(); assert.equal(s.last.ok, true, s.last.message);
  assert.equal(count(w.log.tossed, "diamond"), 7); assert.equal(count(w.log.tossed, "cobblestone"), 70);
  assert.equal(count(w.a.slots, "diamond"), 3); assert.equal(count(w.a.slots, "cobblestone"), 24);
  assert.deepEqual([(await diamond(p)).loose, (await p.items("cobblestone"))[0].total], [3, 24], "the list is right afterwards");
  assert.deepEqual(w.log.chat, ["Keeper: /tpaccept Boss"]);
  const r = (await p.call("GET", "/stash-holder")).requests[0]; assert.equal(r.status, "done"); assert.deepEqual(r.items.map(i => i.given), [7, 70]);
});

test("more than what lies loose comes as a whole shulker box, into the output chest", async t => {
  const p = await stash(t), w = p.w, d = await diamond(p), barrel = (await p.call("GET", "/stash-holder/stashes/1")).list.find(c => c.block === "barrel");
  await p.call("PUT", "/stash-holder/stashes/1", { outputChestId: barrel.id });
  await p.call("POST", "/stash-holder/requests", { stashId: 1, to: "chest", items: [{ fingerprint: d.fingerprint, quantity: 50 }] });
  const s = await p.idle(); assert.equal(s.last.ok, true, s.last.message);
  assert.equal(count(w.c.slots, "diamond"), 10); assert.equal(count(w.c.slots, "shulker_box"), 1); assert.equal(count(w.c.slots, "bread"), 5); assert.equal(count(w.b.slots, "shulker_box"), 0);
  assert.equal((await diamond(p)).total, 94, "it is still in the stash, in another chest"); assert.equal(s.carrying, 0);
});

test("nobody comes: everything goes back and the bot logs off", async t => {
  const p = await stash(t, { settings: { owners: ["Boss"], waitMinutes: 1 }, scale: 0.1 }), w = p.w, d = await diamond(p);
  await p.call("POST", "/stash-holder/requests", { stashId: 1, to: "me", items: [{ fingerprint: d.fingerprint, quantity: 4 }] });
  const s = await p.idle(); assert.equal(s.last.ok, false); assert.match(s.last.message, /didn't come in time/); assert.equal(s.carrying, 0);
  assert.equal(count(w.a.slots, "diamond"), 10); assert.equal((await diamond(p)).loose, 10); assert.equal(count(w.player("Keeper").slots, "diamond"), 0);
});

test("a check says nothing was touched, or what is missing, broken and placed", async t => {
  const p = await stash(t), w = p.w;
  await p.call("POST", "/stash-holder/check-all"); let s = await p.idle(); assert.match(s.last.message, /Nothing was touched/); assert.deepEqual(s.signs, []);
  w.a.slots[2] = null; w.a.slots[1] = null; w.set(45, 64, 40, "air"); w.set(43, 65, 42, "torch"); w.set(43, 65, 41, "short_grass"); w.set(36, 65, 40, "air");
  await until(async () => (await p.call("GET", "/stash-holder")).sweep.finished, 5000);
  await p.call("POST", "/stash-holder/check-all"); s = await p.idle();
  const texts = s.signs.map(x => x.text); assert.deepEqual(texts, ["1 chest gone", "45 items missing", "1 block broken", "1 block placed"], s.last.message);
  assert.deepEqual(s.last.missing.map(m => [m.name, m.count]), [["Cobblestone", 30], ["Diamond", 10], ["Bread", 5]]);
  assert.equal(s.chests, 2); assert.ok(s.checkedAt);
  await p.call("POST", "/stash-holder/stashes/1/ok"); assert.deepEqual((await p.stash()).signs, []);
});

test("a player it doesn't know: it logs off at once and says so", async t => {
  const p = await stash(t), w = p.w; w.onOpen = () => { w.onOpen = null; w.figure("Mallory", new Vec3(50, 65, 50)); };
  await p.call("POST", "/stash-holder/stashes/1/check"); const s = await p.idle();
  assert.equal(s.last.ok, false); assert.match(s.last.message, /player it doesn't know/); assert.deepEqual(s.signs.map(x => x.text), ["1 unknown player near"]); assert.deepEqual(s.last.players, ["Mallory"]);
  assert.equal(p.on.has(1), false); assert.ok(!visible(p.logs).includes("Mallory"));
});

test("a kick in the middle: it comes back, goes on and loses count of nothing", async t => {
  const p = await stash(t), w = p.w, d = await diamond(p), rock = (await p.items("cobblestone"))[0];
  let n = 0; w.onOpen = () => { if (++n === 1) setTimeout(() => w.kick("Keeper"), 500); };
  await p.call("POST", "/stash-holder/requests", { stashId: 1, to: "me", items: [{ fingerprint: rock.fingerprint, quantity: 80 }, { fingerprint: d.fingerprint, quantity: 9 }] });
  await p.phase("handover", 1, 60000); w.come("Boss", "Keeper"); const s = await p.idle();
  assert.equal(s.last.ok, true, s.last.message); assert.equal(w.log.logins >= 3, true);
  assert.equal(count(w.log.tossed, "cobblestone"), 80); assert.equal(count(w.log.tossed, "diamond"), 9); assert.equal(count(w.player("Keeper").slots, "diamond"), 0); assert.equal(count(w.player("Keeper").slots, "cobblestone"), 0);
});

test("other plugins can't send the bot away, and a stop leaves nothing uncounted", async t => {
  const p = await stash(t), w = p.w, d = await diamond(p);
  await p.call("POST", "/stash-holder/requests", { stashId: 1, to: "me", items: [{ fingerprint: d.fingerprint, quantity: 3 }] });
  await p.phase("handover"); const bot = p.on.get(1); bot.chat("/home"); bot.chat("/rtp"); bot.chat("hello"); assert.equal(bot.torikSecret(), true); assert.equal(bot.torikAlone(), true);
  await p.call("POST", "/stash-holder/requests/1/stop"); let s = await p.idle(); assert.deepEqual(w.log.chat, []); assert.equal(s.carrying, 3); assert.match(s.last.message, /still carries 3 items/);
  await p.call("POST", "/stash-holder/stashes/1/back"); s = await p.idle(); assert.equal(s.carrying, 0); assert.equal(s.last.ok, true, s.last.message); assert.equal(count([...w.a.slots, ...w.b.slots, ...w.c.slots], "diamond"), 10);
});

test("a connected stash sends items into the storage and the bot comes back", async t => {
  const got = []; const shared = { homeDump: { chestsNear: b => b.username === "Clerk" ? [{}] : [], async dumpHere(bot, { dump }) { for (const i of bot.inventory.items()) if (dump(i, i.slot)) { got.push([i.name, i.count]); await bot.clickWindow(i.slot, 1, 4); } return { stored: 1, left: 0 }; } } };
  const p = await stash(t, { shared, bots: [{ id: 1, name: "Keeper", username: "Keeper" }, { id: 2, name: "Clerk", username: "Clerk", storageBot: true }], stashOptions: { returnCommand: "/home stash", setHome: true, connected: true } }), w = p.w, d = await diamond(p);
  w.home = HERE.clone(); w.player("Clerk").pos = new Vec3(-40, 65, -40); p.visit(2); await until(() => p.on.get(2)?.entity, 10000); await new Promise(r => setTimeout(r, 500));
  await p.call("POST", "/stash-holder/requests", { stashId: 1, to: "storage", items: [{ fingerprint: d.fingerprint, quantity: 5 }] });
  const s = await p.idle(); assert.equal(s.last.ok, true, s.last.message); assert.deepEqual(got, [["diamond", 5]]); assert.equal(s.away, false);
  assert.deepEqual(w.log.chat, ["Keeper: /tpa Clerk", "Clerk: /tpaccept Keeper", "Keeper: /home stash"]);
  assert.equal((await p.call("GET", "/stash-holder/items?connected=1&q=diamond")).items.length, 1);
});

test("a bot that isn't at its stash says so instead of looking elsewhere", async t => {
  const p = await stash(t), w = p.w; w.player("Keeper").pos = new Vec3(-40, 65, -40);
  await p.call("POST", "/stash-holder/stashes/1/check"); const s = await p.idle(); assert.equal(s.away, true); assert.match(s.last.message, /isn't at this stash/); assert.equal(s.chests, 3); assert.equal(w.log.opened, 0);
});

test("it comes to its owner when asked to, and goes back to the stash", async t => {
  const p = await stash(t, { stashOptions: { returnCommand: "/home stash" } }), w = p.w, d = await diamond(p);
  w.home = HERE.clone(); w.figure("Boss", new Vec3(-20, 65, -20)).accepts = true;
  await p.call("POST", "/stash-holder/requests", { stashId: 1, to: "bring", items: [{ fingerprint: d.fingerprint, quantity: 10 }] });
  const s = await p.idle(); assert.equal(s.last.ok, true, s.last.message); assert.equal(count(w.log.tossed, "diamond"), 10);
  assert.deepEqual(w.log.chat, ["Keeper: /tpa Boss", "Keeper: /home stash"]); assert.ok(w.player("Keeper").pos.distanceTo(HERE) < 5); assert.equal(s.away, false);
});

test("bringing needs a way back, and requests that can't work are refused", async t => {
  const p = await stash(t), d = await diamond(p), ask = b => p.call("POST", "/stash-holder/requests", { stashId: 1, items: [{ fingerprint: d.fingerprint, quantity: 1 }], ...b });
  for (const to of ["bring", "storage"]) await assert.rejects(ask({ to }), e => e.status === 400 || e.status === 409);
  await assert.rejects(ask({ to: "chest" })); await assert.rejects(ask({ to: "moon" }));
  await assert.rejects(ask({ to: "me", items: [] }));
  assert.equal(p.on.has(1), false, "nothing logged on for it");
});

test("more than its bag holds is handed over in turns, its own things stay", async t => {
  const p = await stash(t, { build: w => { w.double(40, 65, 36, Array.from({ length: 54 }, () => ["dirt", 64])); for (let s = 9; s < 41; s++) w.give("Keeper", s, w.item(s % 2 ? "stone_pickaxe" : "bone", 1)); } }), w = p.w;
  const dirt = (await p.items("dirt")).find(i => i.item_name === "dirt"); assert.equal(dirt.total, 54 * 64);
  await p.call("POST", "/stash-holder/requests", { stashId: 1, to: "me", items: [{ fingerprint: dirt.fingerprint, quantity: 500 }] });
  await p.phase("handover"); w.come("Boss", "Keeper"); const s = await p.idle(); assert.equal(s.last.ok, true, s.last.message);
  assert.equal(count(w.log.tossed, "dirt"), 500); assert.equal(count(w.log.tossed, "bone"), 0); assert.equal(count(w.player("Keeper").slots, "bone"), 16); assert.equal((await p.items("dirt")).find(i => i.item_name === "dirt").total, 54 * 64 - 500);
});

test("a chest it can't get at is named, the rest is still listed", async t => {
  const p = await stash(t, { build: w => { for (const [x, z] of [[48, 48]]) { w.chest(x, 65, z, [["emerald", 3]]); for (let y = 65; y <= 67; y++) for (let a = -5; a <= 5; a++) for (let b = -5; b <= 5; b++) if (Math.max(Math.abs(a), Math.abs(b)) === 5) w.set(x + a, y, z + b, "stone"); } }, call: false }), w = p.w;
  await p.call("POST", "/stash-holder/stashes", { name: "Hideout", botId: 1 }); await p.phase("waiting"); w.pull("Boss", "Keeper");
  const s = await p.idle(1, 95000); assert.equal(s.chests, 4); assert.equal(s.unread, 1); assert.match(s.last.message, /Read 3 of 4 chests, 1 it couldn't open/);
  const bad = (await p.call("GET", "/stash-holder/stashes/1")).list.filter(c => c.problem); assert.equal(bad.length, 1); assert.ok(!/\d+, ?\d+/.test(bad[0].problem), bad[0].problem);
});

test("dying is noticed: signs, away, and nothing counted as carried", async t => {
  const p = await stash(t), w = p.w; w.onOpen = () => { w.onOpen = null; w.ouch("Keeper", 0); };
  await p.call("POST", "/stash-holder/stashes/1/check"); const s = await p.idle(); assert.equal(s.last.ok, false); assert.match(s.last.message, /died/); assert.equal(s.away, true); assert.equal(s.carrying, 0); assert.ok(s.signs.some(x => /died/.test(x.text)));
});

test("getting hurt makes it log off", async t => {
  const p = await stash(t), w = p.w; w.onOpen = () => { w.onOpen = null; w.ouch("Keeper", 6); };
  await p.call("POST", "/stash-holder/stashes/1/check"); const s = await p.idle(); assert.match(s.last.message, /hurt/); assert.equal(s.away, false); assert.equal(p.on.has(1), false);
});

test("a restart in the middle: what the bot carries is still known and goes back", async t => {
  const p = await stash(t), w = p.w, d = await diamond(p);
  await p.call("POST", "/stash-holder/requests", { stashId: 1, to: "me", items: [{ fingerprint: d.fingerprint, quantity: 6 }] });
  await p.phase("handover"); await p.stop();
  const q = loadPlugin(w, { db: p.db }); t.after(() => q.stop()); let s = await q.stash(); assert.equal(s.carrying, 6); assert.ok(!s.trip);
  assert.equal((await q.call("GET", "/stash-holder")).requests.filter(r => ["waiting", "running"].includes(r.status)).length, 0);
  await q.call("POST", "/stash-holder/check-all"); s = await q.idle(); assert.equal(s.carrying, 0); assert.deepEqual(s.signs, [], s.last.message); assert.equal((await diamond(q)).total, 94);
});

test("while the bot is on a trip, the place it stands at counts as secret", async t => {
  const p = await stash(t, { call: false }), w = p.w; assert.deepEqual(p.places[0](), []);
  await p.call("POST", "/stash-holder/stashes", { name: "Hideout", botId: 1 }); await p.phase("waiting"); w.pull("Boss", "Keeper");
  await until(() => { const b = p.on.get(1); return b?.entity && b.entity.position.x > 30; }, 10000); assert.ok(p.places[0]().some(s => Math.abs(s.x - 41) < 3)); await p.idle();
});
