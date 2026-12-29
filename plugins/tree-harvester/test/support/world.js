// Gathering's small test server, with trees, a server that buys wood, and an axe that fells.
const { createWorld } = require("../../../gathering/test/support/server");
const { Vec3 } = require("vec3");
const v = (x, y, z) => new Vec3(x, y, z);

// A tree like the game grows them: a trunk with leaves around the top. Its root is at y 65.
function tree(set, x, z, { wood = "oak", height = 5, crown = 4 } = {}) {
  for (let y = 65 + height - crown + 1; y <= 65 + height; y++) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++)
    if (Math.abs(dx) + Math.abs(dz) < (y >= 64 + height ? 2 : 4)) set(x + dx, y, z + dz, `${wood}_leaves`);
  for (let y = 65; y < 65 + height; y++) set(x, y, z, `${wood}_log`);
}
async function createForest({ buys = null, feller = false, stallOnSwap = 0, answer = null, ...options } = {}) {
  const w = await createWorld(options), client = Object.values(w.server.clients)[0], sold = {};
  const say = text => client.write("system_chat", { content: { type: "string", value: text }, isActionBar: false });
  // stallOnSwap: with every 5th change of hand the server stands still that long, except for commands.
  let swaps = 0; if (stallOnSwap) client.prependListener("held_item_slot", () => { if (swaps++ % 5 === 0) w.stall(stallOnSwap); });
  const said = command => {
    if (command !== "sell hand") return;
    const slot = 36 + (w.log.held || 0), item = w.slots[slot];
    if (answer) return say(answer);
    if (!item || !buys?.includes(item.name)) return say("That item can't be sold here.");
    sold[item.name] = (sold[item.name] || 0) + item.count; w.slots[slot] = null; w.sendSlots(); say(`You sold ${item.count} items.`);
  };
  client.on("chat_command", p => said(p.command)); client.on("chat_command_signed", p => said(p.command));
  if (feller) client.on("block_dig", p => {
    if (p.status !== 2) return;
    const { x, y, z } = p.location;
    setTimeout(() => { for (let up = y - 10; up < y + 30; up++) if (/_log$/.test(w.get(x, up, z) || "")) { const n = w.get(x, up, z); w.set(x, up, z, "air"); w.log.felled = (w.log.felled || 0) + 1; w.drop(x, up, z, n); } }, 300);
  });
  const logs = () => { let n = 0; for (let x = -47; x < 63; x++) for (let z = -47; z < 63; z++) for (let y = 65; y < 120; y++) if (/_log$/.test(w.get(x, y, z) || "")) n++; return n; };
  const has = name => w.slots.reduce((n, i) => n + (i?.name === name ? i.count : 0), 0);
  // Marks a leaf as placed by somebody.
  const placed = (x, y, z, name = "oak_leaves") => { const b = w.registry.blocksByName[name]; const S = require("prismarine-block")(w.registry); for (let s = b.minStateId; s <= b.maxStateId; s++) if (/true/.test(String(S.fromStateId(s, 0).getProperties().persistent))) { client.write("block_change", { location: { x, y, z }, type: s }); return; } };
  return { ...w, sold, say, logs, has, placed, client };
}
module.exports = { createForest, tree, v };
