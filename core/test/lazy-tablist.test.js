"use strict";
// rc.106: lazy-tablist.js gives the same tab list header and footer as Mineflayer's own tablist plugin,
// but parses an update only when something reads it.
process.env.DB_PATH = process.env.DB_PATH || "/tmp/torikbot-lazy-tablist-test.db";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const stock = require("mineflayer/lib/plugins/tablist");
const { lazyTablist, stats } = require("../src/bot/lazy-tablist");

function fakeBot(version) {
  const registry = require("prismarine-registry")(version);
  return { registry, supportFeature: f => registry.supportFeature(f), _client: new EventEmitter() };
}
const s = v => ({ type: "string", value: v });
// Updates as the server sends them: JSON text before 1.20.3 (newlines inside values, a missing half),
// NBT from 1.20.3 on.
const UPDATES = {
  "1.20.1": [
    { header: '{"text":"Welcome\nto the server","color":"gold"}', footer: '{"text":"Players: 20"}' },
    { header: '{"text":"Only the header changes","bold":true}' },
    { footer: '{"translate":"chat.type.text","with":["a","b"]}' },
    { header: "", footer: "" },
    { header: '"just a string"', footer: '{"text":"","extra":[{"text":"x","color":"red"},{"text":"y\nz"}]}' }
  ],
  "1.21.4": [
    { header: { type: "compound", name: "", value: { text: s("Hello"), color: s("red") } }, footer: s("plain footer") },
    { header: s("tick 1"), footer: { type: "compound", name: "", value: { text: s(""), extra: { type: "list", value: { type: "compound", value: [{ text: s("a") }, { text: s("b"), bold: { type: "byte", value: 1 } }] } } } } },
    { header: s("tick 2"), footer: s("") },
    { header: { type: "compound", name: "", value: { translate: s("chat.type.text"), with: { type: "list", value: { type: "string", value: ["p", "q"] } } } }, footer: s("end") }
  ]
};
const same = (a, b, what) => {
  assert.equal(JSON.stringify(b.json), JSON.stringify(a.json), what);
  assert.equal(b.toString(), a.toString(), what);
  assert.equal(b.toMotd(), a.toMotd(), what);
};

for (const version of Object.keys(UPDATES)) {
  test(`rc.106 (${version}): the same header and footer as Mineflayer's own plugin, read after every update or only at the end`, () => {
    const ref = fakeBot(version), each = fakeBot(version), end = fakeBot(version);
    stock(ref); lazyTablist(each); lazyTablist(end);
    same(ref.tablist.header, each.tablist.header, "before any update");
    same(ref.tablist.footer, end.tablist.footer, "before any update");
    UPDATES[version].forEach((u, i) => {
      for (const b of [ref, each, end]) b._client.emit("playerlist_header", { ...u });
      same(ref.tablist.header, each.tablist.header, `header after update ${i + 1}`);
      same(ref.tablist.footer, each.tablist.footer, `footer after update ${i + 1}`);
    });
    same(ref.tablist.header, end.tablist.header, "header read only at the end");
    same(ref.tablist.footer, end.tablist.footer, "footer read only at the end");
    assert.deepEqual(Object.keys(end.tablist), ["header", "footer"]);
    assert.equal(JSON.stringify(end.tablist), JSON.stringify(ref.tablist));
  });
}

test("rc.106: nothing is parsed until something reads it, and each update at most once", () => {
  const b = fakeBot("1.21.4"); lazyTablist(b);
  const p0 = stats.parsed;
  for (let i = 0; i < 1000; i++) b._client.emit("playerlist_header", { header: s(`tick ${i}`), footer: s("same") });
  assert.equal(stats.parsed, p0, "1000 updates, nothing read, nothing parsed");
  assert.equal(b.tablist.header.toString(), "tick 999");
  assert.equal(stats.parsed, p0 + 1);
  assert.equal(b.tablist.header.toString(), "tick 999");
  assert.equal(stats.parsed, p0 + 1, "a second read parses nothing");
  assert.equal(b.tablist.footer.toString(), "same");
  assert.equal(stats.parsed, p0 + 2);
});

test("rc.106: a value set by hand stays until the next update; an object of one's own in bot.tablist is updated at once", () => {
  const ref = fakeBot("1.20.1"), b = fakeBot("1.20.1"); stock(ref); lazyTablist(b);
  const mine = { toString: () => "mine" };
  b.tablist.header = mine; ref.tablist.header = mine;
  assert.equal(b.tablist.header, mine);
  b._client.emit("playerlist_header", { footer: '{"text":"f"}' }); ref._client.emit("playerlist_header", { footer: '{"text":"f"}' });
  assert.equal(b.tablist.header, mine, "an update without a header keeps it");
  b._client.emit("playerlist_header", { header: '{"text":"h"}' }); ref._client.emit("playerlist_header", { header: '{"text":"h"}' });
  same(ref.tablist.header, b.tablist.header, "the next header replaces it");
  b.tablist = {}; ref.tablist = {};
  b._client.emit("playerlist_header", { header: '{"text":"own"}', footer: '{"text":"obj"}' }); ref._client.emit("playerlist_header", { header: '{"text":"own"}', footer: '{"text":"obj"}' });
  same(ref.tablist.header, b.tablist.header, "own object, header"); same(ref.tablist.footer, b.tablist.footer, "own object, footer");
});

test("rc.106: Mineflayer's loader uses it in place of its own tablist plugin", async () => {
  const mineflayer = require("mineflayer"), mc = require("minecraft-protocol");
  const client = mc.createClient({ username: "lazytab", auth: "offline", version: "1.21.4", connect: () => {}, hideErrors: true });
  const bot = mineflayer.createBot({ client, username: "lazytab", auth: "offline", plugins: { tablist: lazyTablist }, hideErrors: true, logErrors: false });
  await new Promise(r => bot.once("inject_allowed", () => setImmediate(r)));
  try {
    assert.equal(typeof Object.getOwnPropertyDescriptor(bot.tablist, "header").get, "function", "bot.tablist is the lazy one");
    assert.equal(client.listenerCount("playerlist_header"), 1, "Mineflayer's own listener isn't there");
    client.emit("playerlist_header", { header: s("Hi"), footer: s("there") });
    assert.equal(`${bot.tablist.header}|${bot.tablist.footer}`, "Hi|there");
  } finally { try { bot.end("test over"); } catch {} }
});

test("rc.106: session.js passes it to createBot", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/bot/session.js"), "utf8");
  assert.match(src, /require\("\.\/lazy-tablist"\)/);
  assert.match(src, /plugins:\s*\{\s*tablist:\s*lazyTablist\s*\}/);
});
