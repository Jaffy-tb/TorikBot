// Settings another plugin forces on a bot for a while (the XP farm turns Kill Aura on, ...).
const ALLOWED = new Set(["killAura", "auraDefend", "defendRadius", "auraRange", "auraWallsRange", "auraHostile", "auraNeutral", "auraAnimals", "auraIgnoreNamed",
  "auraIgnoreBabies", "auraAutoSwitch", "escapePlayers", "flight", "auraNeverNames", "auraOnly", "auraNoSweep", "auraYRange", "auraWeapon", "auraPlayers", "auraHitBack", "autoArmor", "autoTotem", "auraWard", "auraFriends"]);
function createOverrides() {
  const byBot = new Map();   // id -> Map(owner -> patch), in the order the owners came
  const merged = new Map();  // id -> one patch
  function rebuild(id) { const m = byBot.get(id); if (m?.size) merged.set(id, Object.assign({}, ...m.values())); else { byBot.delete(id); merged.delete(id); } }
  return {
    set(id, owner, patch) {
      if (!byBot.has(id)) byBot.set(id, new Map());
      const m = byBot.get(id);
      if (patch) m.set(owner, Object.fromEntries(Object.entries(patch).filter(([k, v]) => ALLOWED.has(k) && v !== undefined))); else m.delete(owner);
      rebuild(id);
    },
    clear(id, owner) { byBot.get(id)?.delete(owner); rebuild(id); },
    of: id => merged.get(id) || null,
    owners: id => [...(byBot.get(id)?.keys() || [])]
  };
}
module.exports = { createOverrides };
