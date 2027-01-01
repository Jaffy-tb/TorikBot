// Which room comes next. The bots build what helps them most first: a place to keep things, then what
// makes the rest of the work quicker, then what the other rooms wait for. Every choice comes with its reason.
const words = n => String(n).replace(/_/g, " ");
const SMELTED = /^(glass|iron_ingot|stone|smooth_stone|deepslate|brick|terracotta|hopper|anvil|piston|iron_door)$|_(glass|bricks)$/;
const BASE = { sugarcane: 26, endgrinder: 25, mobtower: 25, enchanting: 24, anvil: 22, brewing: 18, pumpkin: 16, melon: 15, cactus: 12, pen: 12, bedroom: 6 };

// rooms: [{ g, type, name, left: Map item -> count still to place, blocks: how many in all }]
// state: { storage: chests the crew can use, stock(item) -> how many there are, short: the crew's own list of what it lacks,
//   fields: crop farms that stand, ovens, bench: false when a crew on its own has no furnace, no crafting table at the base yet and has to work out there }
// -> [{ g, name, why, score }], best first
function rank(rooms, { storage = false, stock = () => 0, short = {}, ovens = true, bench = true, fields = 0 } = {}) {
  const smelt = rooms.reduce((n, r) => n + [...r.left].reduce((a, [k, c]) => a + (SMELTED.test(k) ? c : 0), 0), 0), has = t => rooms.some(r => r.type === t), first = t => Math.min(...rooms.filter(r => r.type === t).map(r => r.g)), books = rooms.reduce((n, r) => n + (r.left.get("lectern") || 0) * 3 + (r.left.get("bookshelf") || 0) * 3, 0);
  return rooms.map(r => {
    let score = BASE[r.type] ?? 14, why = "nothing else is more urgent";
    const say = (n, text) => { if (n > score) { score = n; why = text; } };
    if (r.type === "storage") storage || r.g !== first("storage") ? say(23, "more room for materials") : say(short.chests ? 110 : 100, short.chests ? "bots throw things away because there is nowhere to keep them" : "there is nowhere to keep materials yet");
    if (r.type === "crops" && (fields || r.g !== first("crops"))) say(28, "more to sell to the farmers"); else if (r.type === "crops") short.noFood || (short.food !== undefined && short.food < 12) ? say(105, "the bots run out of food") : say(74, "potatoes and carrots grow while the rest is built, and feed the bots");
    if (r.type === "furnace") smelt > 100 ? say(short.smelting ? 80 : 60, `about ${smelt} things of the rest still have to be smelted`) : say(20, "for later smelting");
    if (r.type === "furnace" && !ovens && smelt) say(96, "until it stands, everything gets smelted out there, one bot at a time");
    if (r.type === "workshop" && !bench) say(70, "until there is a crafting table, everything gets made out there");
    if (r.type === "workshop") say(34, "crafting tables and a stonecutter at hand");
    if (r.type === "breeder") has("librarians") || has("trading") ? say(44, "the halls need villagers, and those take time to grow up") : say(20, "villagers for later");
    if (r.type === "librarians" || r.type === "trading") say(has("breeder") ? 32 : 40, has("breeder") ? "the villagers from the breeding room move in here" : "villagers can move in here");
    if (r.type === "sugarcane" && books > 60) say(42, "paper for all the books the rest needs");
    if (r.type === "endgrinder" || r.type === "mobtower") say(BASE[r.type], "XP for enchanting and the anvils");
    if (r.type === "enchanting" || r.type === "anvil") say(BASE[r.type], "better gear for the bots and you");
    // What is there already counts, and small rooms go before big ones.
    let need = 0, have = 0; for (const [k, c] of r.left) { need += c; have += Math.min(c, stock(k)); } const ready = need ? have / need : 1;
    score += ready * 12 - Math.min(10, r.blocks / 300); if (ready > 0.7 && why === "nothing else is more urgent") why = "most of its materials are there already";
    const waits = [...r.left.keys()].filter(k => (short.cannot || []).includes(k)); if (waits.length && score < 90) { score -= 15; why = `it still needs ${waits.slice(0, 3).map(words).join(", ")} from you, so it comes later`; }
    return { g: r.g, name: r.name, type: r.type, why, score };
  }).sort((a, b) => b.score - a.score || a.g - b.g);
}
module.exports = { rank };
