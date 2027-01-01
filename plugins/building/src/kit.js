// The gear of a crew on its own: every bot makes itself a full set of diamond tools and armor before it
// works for the build, and again when a piece breaks or is lost. This file knows what it has and wears.
const GOOD = /^(diamond|netherite)_/, RANK = ["wooden", "leather", "golden", "stone", "chainmail", "copper", "iron", "turtle", "diamond", "netherite"];
const ARMOR = { helmet: ["head", 5], chestplate: ["torso", 6], leggings: ["legs", 7], boots: ["feet", 8] };
// In the order they are made, with the diamonds each one takes.
const COST = { pickaxe: 3, chestplate: 8, leggings: 7, helmet: 5, boots: 4, sword: 2, axe: 3, shovel: 1, hoe: 2 };
const kindOf = n => Object.keys(COST).find(k => n.endsWith(`_${k}`)) || null, rank = n => RANK.findIndex(m => n.startsWith(`${m}_`));
const spent = i => !!i.maxDurability && i.maxDurability - (i.durabilityUsed || 0) < Math.min(60, i.maxDurability * 0.06);   // about to break
const own = bot => [...bot.inventory.items(), ...Object.values(ARMOR).map(([, s]) => bot.inventory.slots[s]).filter(Boolean)];

// The pieces it still has to make: ["diamond_pickaxe", ...]. An elytra stays where it is.
function missing(bot) {
  const have = new Set(own(bot).filter(i => (GOOD.test(i.name) || i.name === "elytra") && !spent(i)).map(i => i.name === "elytra" ? "chestplate" : kindOf(i.name)));
  return Object.keys(COST).filter(k => !have.has(k)).map(k => `diamond_${k}`);
}
// Armor it has nothing at all for.
const bare = bot => Object.keys(ARMOR).filter(k => !own(bot).some(i => kindOf(i.name) === k || (k === "chestplate" && i.name === "elytra")));
const left = i => i.maxDurability ? i.maxDurability - (i.durabilityUsed || 0) : Infinity;   // how many blocks it still digs
// Gear it has better pieces for. Of everything the best working one stays. Of the pickaxes at least two, and more
// (it makes several for a long trip) until they are good for 500 blocks: without one it can't even get a new one.
function surplus(bot, items) {
  const out = []; for (const k of Object.keys(COST)) {
    const worn = ARMOR[k] && bot.inventory.slots[ARMOR[k][1]], l = items.filter(i => kindOf(i.name) === k).sort((a, b) => spent(a) - spent(b) || rank(b.name) - rank(a.name) || left(b) - left(a));
    let stay = 1, digs = 0; if (k === "pickaxe") { stay = 0; for (const i of l) { if (stay >= 2 && (digs >= 500 || spent(i) || stay >= 5 || i.name.startsWith("wooden_"))) break; stay++; digs += left(i); } }
    out.push(...l.slice(stay), ...(worn && l[0] && (worn.name === "elytra" || spent(worn) && !spent(l[0]) ? false : rank(worn.name) >= rank(l[0].name)) ? [l[0]] : []));
  } return out;
}
// Of those, what is worth keeping: diamond gear that still does its work. It goes into the crew's storage, for the next bot
// that loses its own, and isn't thrown away (two leggings and a pickaxe went for a few blocks more room).
// Only what is more than MANY pieces goes after all, should there be no storage for so long.
const MANY = 9, good = i => GOOD.test(i.name) && !!kindOf(i.name) && !spent(i);
const spares = (bot, items) => surplus(bot, items).filter(good).slice(0, MANY);
const cost = names => names.reduce((n, x) => n + (COST[kindOf(x)] || 0), 0);
// The pieces it has the diamonds for already.
const ready = bot => { const n = bot.inventory.items().reduce((t, i) => t + (i.name === "diamond" ? i.count : 0), 0); return missing(bot).filter(x => cost([x]) <= n); };
// How far it still is from a full set, as one number: goes down with every diamond, piece and better pickaxe.
function todo(bot) {
  const l = missing(bot), n = bot.inventory.items().reduce((t, i) => t + (i.name === "diamond" ? i.count : 0), 0), picks = own(bot).filter(i => kindOf(i.name) === "pickaxe" && !spent(i)).map(i => ["wooden", "golden", "stone", "copper", "iron", "diamond", "netherite"].findIndex(m => i.name.startsWith(`${m}_`)) + 1);
  return cost(l) - Math.min(n, cost(l)) + l.length + bare(bot).length + Math.max(0, 5 - Math.max(0, ...picks));
}
const isGear = n => n === "diamond" || !!kindOf(n);

const nap = ms => new Promise(r => setTimeout(r, ms));
// Puts the best piece of every kind on. What comes off is thrown away with drop, else it stays in the bag. Pieces with a name of their own always stay.
async function wear(bot, { drop = false, plain = i => !i.customName } = {}) {
  for (const [kind, [where, slot]] of Object.entries(ARMOR)) {
    const on = bot.inventory.slots[slot]; if (on && (on.name === "elytra" || rank(on.name) < 0)) continue;   // its own choice, or a server's special piece
    const best = bot.inventory.items().filter(i => kindOf(i.name) === kind && rank(i.name) >= 0 && !spent(i)).sort((a, b) => rank(b.name) - rank(a.name))[0];
    if (best && (!on || spent(on) || rank(best.name) > rank(on.name))) { await bot.equip(best, where); await nap(300); }   // one thing after the other: the server's answer to the last click is still on its way
    const worse = () => bot.inventory.items().find(i => plain(i) && kindOf(i.name) === kind && !good(i) && rank(i.name) >= 0 && rank(i.name) < rank(bot.inventory.slots[slot]?.name || ""));
    if (drop) for (let n = 0, i; n < 4 && (i = worse()); n++) { await require("./bag").toss(bot, i, plain); await nap(300); }
  }
}
module.exports = { missing, bare, cost, ready, todo, wear, isGear, surplus, spares, COST };
