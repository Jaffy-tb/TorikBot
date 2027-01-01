// Potatoes and carrots are their own seed. A crop farm needs hundreds of them, but not all have to be brought: a harvest
// gives more than twice of what was planted (Farming harvests also while the rest of the field is still empty). So a crew
// on its own brings as many as it takes for the next harvest to fill the field, and more whenever there are too few of
// them. It finds them in villages. It buys them only with the build setting shopStart, as those are things that villagers
// pay for, and no longer once the price has climbed too far. And until all is planted nobody eats them.
const STARTS = new Set(["potato", "carrot"]), PLANTS = { potato: "potatoes", carrot: "carrots" };
const START = 32;               // of a small field that many, and at most that many in one purchase
const SHARE = 0.4;              // of a bigger one this part: one harvest gives about 2.7 for each plant
const SOME = 0.75;              // with this much of that planted, stored or on the way nobody goes out for the rest
const DEAR = 2;                 // times the lowest price they were bought for: then the shop has to wait
const ENOUGH = 4;               // a bot that found this many out there plants them first
const AGAIN_MS = 60 * 60000;    // nothing found: another try after this long
const SOON_MS = 5 * 60000;      // and when the shop is no way out either: a field that nobody finds plants for stays empty for good
const PLACES = 6, MORE = 24;    // random places a trip looks at, and how many then
const SEEKERS = 3;              // so many bots look at once for a big field: most places have no village near
const STILL_MS = 60 * 60000;    // a field is ripe in about half an hour: with nothing more after this long, its harvest isn't coming
const isStart = n => STARTS.has(n);
// Did more of them come in, planted, stored or in a bag, since the last look? seen: Map item -> { n, at }. -> true once that is too long ago
const still = (seen, item, n, now) => { const x = seen.get(item); if (!x || n > x.n) { seen.set(item, { n, at: now }); return false; } x.n = n; return now - x.at > STILL_MS; };
// total: how many of them the crop farms are planned with. -> how many it takes until the field does the rest by itself
const goal = (total = 0) => total > 0 ? Math.min(total, Math.max(START, Math.ceil(total * SHARE))) : START, few = (have, total) => have < goal(total) * SOME;
// What a trip is for, with only that many of those. have(item): what is planted, stored, carried or being fetched.
// still(item): the harvest that should fill the rest doesn't come. Then the crew goes out for all of it.
const trim = (list, have, total = () => 0, still = () => false) => list.flatMap(x => !isStart(x.item) || still(x.item) ? [x] : few(have(x.item), total(x.item)) ? [{ ...x, count: Math.min(x.count, goal(total(x.item)) - have(x.item)) }] : []);
// How many of them may still be bought. bought: how many this build got already · low: the lowest price so far · price: today's
const mayBuy = ({ total, bought = 0, low = null, price = null }) => low > 0 && price > low * DEAR ? 0 : Math.max(0, goal(total) - bought);
module.exports = { isStart, trim, goal, few, still, mayBuy, STARTS, PLANTS, START, ENOUGH, AGAIN_MS, SOON_MS, STILL_MS, PLACES, MORE, SEEKERS };
