// A bot in a small world with a made-up shop, and a list of cases that all run at once.
const test = require("node:test"), Database = require("better-sqlite3"), { Vec3 } = require("vec3");
const { createWorld } = require("../../../building/test/support/world"), { addShop } = require("./shop"), { create } = require("../../src/memory"), { createService } = require("../../src/service");
async function setup(o, f = {}) {
  const w = await createWorld({ size: 5 }), db = new Database(":memory:"); db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)"); const shop = addShop(w, o), bot = await w.join("Buyer", new Vec3(8.5, 65, 8.5)), logs = [], mem = create(db), said = [];
  const s = createService({ mem, botOf: () => bot, log: (l, t) => { logs.push(`${l} ${t}`); if (process.env.VERBOSE) console.log(l, t); }, ...f }); return { w, db, shop, bot, mem, s, logs, said, // Gives items and waits until the bot sees them: on a busy PC that takes a while.
    async give(...l) { for (const [n, c] of l) w.give("Buyer", n, c); for (const end = Date.now() + 20000; Date.now() < end && !l.every(([n, c]) => this.has(n) >= c);) await new Promise(r => setTimeout(r, 20)); await new Promise(r => setTimeout(r, 100)); }, has: n => bot.inventory.items().reduce((t, i) => t + (i.name === n ? i.count : 0), 0), async close() { shop.close(); w.close(); await new Promise(r => setTimeout(r, 150)); } };
}
// All at once, each in a world of its own: they mostly wait.
const all = [], only = process.env.ONLY && new RegExp(process.env.ONLY), run = (name, o, fn, f) => (!only || only.test(name)) && all.push([name, async () => { const t = await setup(o, f); try { await fn(t); } finally { await t.close(); } }]);
const go = name => test(name, { concurrency: 24, timeout: 300000 }, async t => { await Promise.all(all.map(([name, fn]) => t.test(name, { timeout: 180000 }, fn))); });
module.exports = { setup, run, go, P: "test" };
