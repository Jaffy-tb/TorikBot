// This plugin's settings, plus read-only lookups into tables other plugins own.
const DEFAULTS = { radius: 10, keepFood: true, whisperEnabled: true, whisperCommand: "!drop", skipStorageChests: true, keepItems: [],
  // Go home and dump
  tripMethod: "home",      // home (the home command; walks to homeSpot if that fails) | walk (to homeSpot)
  homeCommand: "/home",
  rtpCommand: "/rtp",      // if /home doesn't go through: this first, then /home again ("" = off)
  homeSpot: null,          // { x, y, z } near the storage base's Drop-Off chest
  tripWaitSeconds: 10,     // how long the home command may take (warm-up)
  autoWhenFull: false,     // bots with a job (fishing, gathering) go home and dump by themselves when full
  onlyNamedChest: true,    // dump ONLY into the chest with this name (read from the chest's title)
  dumpChestName: "dumpchest"
};
function create(db) {
  const tableExists = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  function config() {
    try { return { ...DEFAULTS, ...JSON.parse(db.prepare("SELECT value FROM settings WHERE key='inventory_drop_config'").get()?.value || "{}") }; }
    catch { return { ...DEFAULTS }; }
  }
  function setConfig(input = {}) {
    const next = { ...config() };
    if (input.radius !== undefined) next.radius = Math.max(1, Math.min(32, Math.floor(Number(input.radius) || 10)));
    for (const k of ["keepFood", "whisperEnabled", "skipStorageChests", "autoWhenFull", "onlyNamedChest"]) if (input[k] !== undefined) next[k] = !!input[k];
    if (input.tripMethod !== undefined) { if (!["home", "walk"].includes(input.tripMethod)) throw new Error("Trip method must be home or walk."); next.tripMethod = input.tripMethod; }
    if (input.homeCommand !== undefined) {
      const v = String(input.homeCommand).trim();
      if (!v.startsWith("/") || v.length > 100) throw new Error("The home command must start with /, like /home.");
      next.homeCommand = v;
    }
    if (input.dumpChestName !== undefined) {
      const v = String(input.dumpChestName).trim();
      if (!v || v.length > 50) throw new Error("The dump chest name is 1 to 50 characters, like dumpchest.");
      next.dumpChestName = v;
    }
    if (input.rtpCommand !== undefined) {
      const v = String(input.rtpCommand).trim();
      if (v && (!v.startsWith("/") || v.length > 100)) throw new Error("The random teleport command must start with /, like /rtp (or leave it empty).");
      next.rtpCommand = v;
    }
    if (input.tripWaitSeconds !== undefined) next.tripWaitSeconds = Math.max(0, Math.min(120, Math.floor(Number(input.tripWaitSeconds) || 0)));
    if (input.homeSpot !== undefined) {
      const h = input.homeSpot;
      if (h === null || h === "" || (h && [h.x, h.y, h.z].every(v => v === "" || v == null))) next.homeSpot = null;
      else {
        const p = { x: Number(h.x), y: Number(h.y), z: Number(h.z) };
        if (![p.x, p.y, p.z].every(Number.isFinite)) throw new Error("The home spot needs numbers for x, y and z.");
        next.homeSpot = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
      }
    }
    if (input.keepItems !== undefined) {
      if (!Array.isArray(input.keepItems)) throw new Error("keepItems must be a list of item ids.");
      const list = [...new Set(input.keepItems.map(s => String(s).trim().toLowerCase().replace(/^minecraft:/, "")).filter(Boolean))];
      const bad = list.find(s => !/^[a-z0-9_*]{1,64}$/.test(s));
      if (bad) throw new Error(`"${bad}" isn't an item id. Use ids like diamond_sword, or * as a wildcard like *_pickaxe.`);
      if (list.length > 200) throw new Error("Keep at most 200 entries.");
      next.keepItems = list;
    }
    if (input.whisperCommand !== undefined) {
      const v = String(input.whisperCommand).trim();
      if (!v || v.length > 32 || /\s/.test(v)) throw new Error("The whisper command is one word, up to 32 characters, like !drop.");
      next.whisperCommand = v;
    }
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('inventory_drop_config', ?)").run(JSON.stringify(next));
    return next;
  }
  // The list from the Trusted players plugin. Empty if that plugin was never installed.
  function isTrusted(name) {
    if (!name || !tableExists("trusted_players")) return false;
    return !!db.prepare("SELECT 1 FROM trusted_players WHERE name=? COLLATE NOCASE").get(String(name));
  }
  // Chests registered with the storage plugin, so the storage bot never dumps into its own index.
  function isStorageChest(pos) {
    if (!tableExists("chests")) return false;
    return !!db.prepare("SELECT 1 FROM chests WHERE x=? AND y=? AND z=?").get(pos.x, pos.y, pos.z);
  }
  // The storage network's Drop-Off chests (storage plugin), read-only.
  // id: the bot that asks; one of a storage of its own (core rc.121) gets that one's Drop-Off chests.
  function dropoffs(id = null) {
    const own = globalThis.TorikBotShared?.storages?.dumpOf?.(id); if (own) return own.putChests();
    const picked = globalThis.TorikBotShared?.storage?.putChests?.();   // no storage plugin: the owner's picked chests
    if (picked) return picked;
    if (!tableExists("chests")) return [];
    try { return db.prepare("SELECT x,y,z FROM chests WHERE role='dropoff' AND enabled=1").all(); } catch { return []; }
  }
  // Where the named dump chest is: chests the storage plugin scanned with that name, plus
  // spots this plugin found by opening chests (remembered, and forgotten if renamed).
  const { norm } = require("./chest-title");
  function namedChests(name) {
    const want = norm(name), out = [];
    if (tableExists("chests")) {
      // The storage bot's Drop-Off chest with that name comes first (pri 0).
      try { for (const c of db.prepare("SELECT x,y,z,role,detected_name FROM chests WHERE enabled=1 AND detected_name IS NOT NULL").all()) if (norm(c.detected_name) === want) out.push({ x: c.x, y: c.y, z: c.z, pri: c.role === "dropoff" ? 0 : 1 }); } catch {}
    }
    for (const p of (json("inventory_drop_named_chests") || {})[want] || []) out.push({ ...p, pri: 2 });
    return out;
  }
  function remember(name, pos) {
    const all = json("inventory_drop_named_chests") || {}, want = norm(name), list = all[want] || [];
    if (list.some(p => p.x === pos.x && p.y === pos.y && p.z === pos.z)) return;
    all[want] = [{ x: pos.x, y: pos.y, z: pos.z }, ...list].slice(0, 8);
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('inventory_drop_named_chests', ?)").run(JSON.stringify(all));
  }
  // Other plugins' saved jobs: which bots fish (and the fishing junk list) or gather.
  const json = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  // Jobs: storage (the storage bot), fishing, gathering, or none.
  const job = (id, storageBotId) => id === storageBotId ? "storage" : json("fishing_bots")?.[id] ? "fishing" : json("gathering_running")?.[id] ? "gathering" : null;
  const fishingJunk = () => (json("fishing_config")?.junkItems || []).map(s => String(s).toLowerCase().replace(/^minecraft:/, ""));
  // The settings as they are for one bot. In a storage of its own the Drop-Off chests are known, so they need
  // no name, and home is there.
  function configOf(id) {
    const cfg = config(), S = globalThis.TorikBotShared?.storages; if (S?.idOf(id) == null) return cfg;
    return { ...cfg, onlyNamedChest: false, homeSpot: S.homeOf(id) };
  }
  return { config, configOf, setConfig, isTrusted, isStorageChest, dropoffs, namedChests, remember, job, fishingJunk, hasTrustedPlugin: () => tableExists("trusted_players") };
}
module.exports = { create, DEFAULTS };
