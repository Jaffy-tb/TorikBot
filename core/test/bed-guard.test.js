const test = require("node:test"), assert = require("node:assert");
const { install } = require("../src/bot/bed-guard");
test("no click on a bed leaves the bot in the End, everything else does", () => {
  const sent = [], bot = { game: { dimension: "the_end" }, _client: { write: (n, d) => sent.push([n, d]) }, blockAt: p => ({ name: p.x === 1 ? "white_bed" : "stone" }) };
  install(bot); install(bot); const click = x => bot._client.write("block_place", { location: { x, y: 1, z: 1 } });
  assert.throws(() => click(1), /beds blow up/); click(2); bot._client.write("use_item", {}); assert.equal(sent.length, 2);
  bot.game.dimension = "overworld"; click(1); bot.game.dimension = "minecraft:overworld"; click(1); assert.equal(sent.length, 4);
});
