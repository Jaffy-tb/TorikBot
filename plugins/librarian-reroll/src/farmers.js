// The farmers of a hall: which villagers become one, which offers are good enough, and what they are sold.
// A farmer buys crops for emeralds, and those pay for locking the librarians and for bookshelves.
const CROPS = ["potato", "carrot", "wheat", "beetroot", "pumpkin", "melon"], FIRST = ["potato", "carrot", "wheat", "beetroot"];   // FIRST: what a farmer can buy from the start
const MOST = 3, STEP_DOWN = 60;   // by itself: farmers in the hall of a base on its own; tries until one crop will do instead of two
const DEAR = 1.3;                 // a price this much over the normal one: the villager had a lot of it, so it rests until the price is down

const sale = (o, crops) => o.gives === "emerald" && !o.also && crops.includes(o.pay);
const buys = (offers, crops = CROPS) => [...new Set((offers || []).filter(o => sale(o, crops)).map(o => o.pay))];
// Good enough to keep? Two of the wanted crops when two can be had, later any one of them.
function fits(offers, crops, tries = 0) {
  const start = FIRST.filter(c => crops.includes(c)), n = buys(offers, start.length ? crops : CROPS).length;
  return n >= (tries < STEP_DOWN ? Math.min(2, start.length || 1) : 1) || (tries >= STEP_DOWN * 3 && buys(offers).length > 0);
}
// Later levels are luck: when every farmer has grown and none buys a wanted crop, one more is worth a try.
function wanted(base, farmers, crops) {
  const late = crops.filter(c => !FIRST.includes(c)); if (!base || !late.length || farmers.length < base || farmers.length >= base + 3) return base && Math.max(base, Math.min(farmers.length, base + 3));
  const grown = farmers.every(s => s.state === "locked" && (s.offers || []).length > 2);
  return grown && late.some(c => c === "pumpkin" && !farmers.some(s => buys(s.offers).includes(c))) ? farmers.length + 1 : farmers.length;
}
module.exports = { CROPS, MOST, DEAR, buys, fits, wanted };
