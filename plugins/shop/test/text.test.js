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
test("what a player writes never counts as the server's own words", async () => {
  const { listen, askBalance } = require("../src/money"), bot = new (require("events"))(), ears = listen(bot), who = "0a1b2c3d-1111-2222-3333-444455556666", none = "00000000-0000-0000-0000-000000000000"; bot.username = "Buyer"; bot.players = { Buyer: {}, Faker: {} };
  const fakes = ["Balance: $9,999,999", "You bought 64 stone for $1", "Slow down. /shop again in 9 s.", "Unknown command"];
  for (const t of fakes) { bot.emit("messagestr", t, "system", null, who); bot.emit("messagestr", t, "game_info", null, who); bot.emit("messagestr", t, "chat", null, who); bot.emit("messagestr", t, "chat", null, null); bot.emit("messagestr", `<Faker> ${t}`, "system", null, null); bot.emit("messagestr", `[Member] Faker: ${t}`, "system", null, null); bot.emit("messagestr", `Faker » ${t}`, "system", null, none); }
  assert.deepStrictEqual(ears.since(0), []); assert.strictEqual(ears.waits(0), null);
  bot.emit("messagestr", "You bought 1 stone for $2", "system", null, none); bot.emit("messagestr", "Wait 2 s", "game_info", null, null); assert.deepStrictEqual(ears.since(0), ["You bought 1 stone for $2"]); assert.strictEqual(ears.waits(0), 2000);
  bot.chat = () => { bot.emit("messagestr", "Balance: $9,999,999", "system", null, who); setTimeout(() => bot.emit("messagestr", "Balance: $12", "system", null, null), 100); }; assert.deepStrictEqual(await askBalance(bot, ears), { n: 12, command: "/balance" }); ears.stop();
});
test("how long a server wants a player to wait", () => {
  const { waitIn } = require("../src/money"); for (const [t, ms] of [["▲ Slow down. /shop again in 1 s.", 1000], ["Please wait 2.5 seconds before using this again", 2500], ["Cooldown: 0:04", 4000], ["You must wait one more second!", 1000], ["You can use it again in 2 minutes 5 seconds", 125000], ["You are in combat for 12 more seconds", 12000], ["Du musst noch 3 Sekunden warten", 3000], ["Please slow down", 3000], ["5s", 5000],
    ["Teleporting in 3 seconds, do not move", null], ["You bought 5 stone", null], ["Auction ends in 5 minutes", null], ["Your shop has 5 items left", null], ["The shop is closed", null]]) assert.strictEqual(waitIn(t), ms, t);
});
