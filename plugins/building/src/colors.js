// What a storage room's chests by the door are for is seen on the floor: red under the dump chests, green under the output chest.
// Any block of the color will do. It goes in once the base stands, so that no room waits for it, in place of the wall block there,
// and the chest on top stays as it is with all that is in it.
const FULL = "(wool|concrete|terracotta|glazed_terracotta|stained_glass)";
const IS = { red: new RegExp(`^(red_${FULL}|redstone_block|red_sandstone|(cut|smooth|chiseled)_red_sandstone|red_nether_bricks|nether_wart_block|red_mushroom_block)$`), green: new RegExp(`^((green|lime)_${FULL}|moss_block|emerald_block|slime_block)$`) };
const KINDS = { red: ["redstone_block", "red_terracotta", "red_sandstone", "red_wool", "red_concrete"], green: ["green_terracotta", "moss_block", "green_wool", "lime_wool", "green_concrete", "emerald_block"] }, ROLE = { dropoff: "red", bringto: "green" };
// The floor right under the lowest chest of a stack: [{ i, color }]. Under a trash chest nothing changes.
function spots(bp) {
  const out = []; for (const a of bp?.areas || []) if (a.kind === "storage") for (const c of a.chests || []) {
    const color = ROLE[c.role], w = c.y > 0 && bp.get(c.x, c.y - 1, c.z); if (!color || !w || /^(air|chest|barrel)$/.test(w.name) || IS[color].test(w.name) || /_slab$|_stairs$/.test(w.name)) continue; out.push({ i: bp.at(c.x, c.y - 1, c.z), color, was: w.name });
  } return out;
}
// The cells that have their color in the plan.
const under = bp => { const out = new Set(); for (const a of bp?.areas || []) if (a.kind === "storage") for (const c of a.chests || []) { const w = ROLE[c.role] && c.y > 0 && bp.get(c.x, c.y - 1, c.z); if (w && IS[ROLE[c.role]].test(w.name)) out.add(bp.at(c.x, c.y - 1, c.z)); } return out; };
// Which block: one that lies there already, else one the bots can make or find themselves. null: none.
const choose = (color, count, { stock = () => 0, possible = () => false } = {}) => KINDS[color].find(n => stock(n) >= count) || KINDS[color].find(n => possible(n)) || null;
// kinds: { red, green }. The spots belong to no room any more: a storage in use doesn't count as unbuilt for it.
function paint(bp, list, kinds) {
  let n = 0; for (const { i, color, name } of list) { const k = name || kinds[color]; if (!k) continue; bp.cells[i] = bp.code(k, {}); if (bp.group) bp.group[i] = 0; n++; } return n;
}
module.exports = { spots, under, choose, paint, IS, KINDS };
