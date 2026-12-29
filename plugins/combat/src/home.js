// Where a bot's home is.
const KEEP_MS = 10000;
const spotOf = s => s && [s.x, s.y, s.z].every(v => typeof v === "number" && Number.isFinite(v)) ? { x: s.x, y: s.y, z: s.z } : null;

function createHomes(saved, now = Date.now) {
  const kept = new Map();   // id -> { at, home }
  function find(id) {
    const S = globalThis.TorikBotShared?.storages, away = S?.idOf(id) != null;   // a bot of a storage of its own (core rc.121) never lives at the main base
    const choices = [
      ["this page", () => saved.options(id).homeSpot],
      ["the gathering job", () => saved.table("gathering_jobs")[id]?.homePosition],
      ...(away ? [["its own storage", () => S.homeOf(id)]] : [
      ["Drop inventory", () => saved.table("inventory_drop_config").homeSpot],
      ["your chests", () => globalThis.TorikBotShared?.storage?.putChests?.()[0]],   // no storage plugin
      ["the storage Drop-Off chest", () => saved.rows("SELECT x,y,z FROM chests WHERE role='dropoff' AND enabled=1 ORDER BY id LIMIT 1")[0]]
      ])
    ];
    for (const [from, read] of choices) { const spot = spotOf(read()); if (spot) return { ...spot, from }; }
    return null;
  }
  function of(id) {
    let k = kept.get(id);
    if (!k || now() - k.at >= KEEP_MS) kept.set(id, k = { at: now(), home: find(id) });
    return k.home;
  }
  const away = (home, p) => Math.hypot(p.x - home.x, p.z - home.z);
  return { of, away, forget: id => kept.delete(id) };
}
module.exports = { createHomes };
