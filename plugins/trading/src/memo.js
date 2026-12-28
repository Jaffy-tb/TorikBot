// 1.4.19: storage counts remembered for a moment. selfCraft's sort comparators asked storage for
// the same item's count about 200 times in one go, and each ask lists every storage chest and
// reads the index (0.4 s pauses for every bot). A count is kept at most `ms`, and forget() drops
// them all (after this bot takes from storage, or once an unpack it asked for is done).
function memoFor(ms = 2000, now = () => Date.now()) {
  let at = -Infinity, map = new Map();
  const forget = () => { map = new Map(); at = now(); };
  const get = (key, fn) => {
    if (now() - at > ms) forget();
    if (map.has(key)) return map.get(key);
    const v = fn(); map.set(key, v); return v;
  };
  return { get, forget };
}
module.exports = { memoFor };
