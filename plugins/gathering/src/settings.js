// Per-bot settings: what they are, how input is checked, and how they are stored.
const { pretty } = require("./util");

const fail = message => Object.assign(new Error(message), { status: 400 });

// ---- Field types: each turns user input into a clean value or throws a readable error ----
const whole = (def, min, max, { blank } = {}) => ({
  def,
  read(v, name) {
    if (v === null || v === undefined || (typeof v === "string" && !v.trim())) {
      if (blank !== undefined) return blank;
      throw fail(`${pretty(name)}: a number is needed`);
    }
    const n = typeof v === "number" || typeof v === "string" ? Math.floor(Number(v)) : NaN;
    if (!Number.isFinite(n) || n < min || n > max) throw fail(`${name}: choose a number between ${min} and ${max}`);
    return n;
  }
});
const oneOf = (def, ...values) => ({
  def,
  read(v, name) { if (!values.includes(v)) throw fail(`${name} must be one of: ${values.join(", ")}`); return v; }
});
const flag = def => ({ def, read: v => v === "false" ? false : !!v });
const command = (def, whenBlank) => ({
  def,
  read(v, name) {
    const s = String(v ?? "").trim();
    if (!s) return whenBlank;
    if (!s.startsWith("/") || s.length > 100) throw fail(`${name} must start with / and be at most 100 characters`);
    return s;
  }
});
const names = (def, most = 64) => ({
  def,
  read(v) {
    const parts = Array.isArray(v) ? v : String(v ?? "").split(/[,\n]/);
    const clean = parts.map(p => String(p ?? "").trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_")).filter(Boolean);
    return [...new Set(clean)].slice(0, most);
  }
});
function readPoint(v, name, { anyHeight = false } = {}) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "string") {
    const n = v.trim().split(/[\s,]+/).map(Number);
    v = n.length === 2 && anyHeight ? { x: n[0], y: null, z: n[1] } : n.length === 3 ? { x: n[0], y: n[1], z: n[2] } : {};
  }
  const noHeight = anyHeight && (v.y === null || v.y === undefined || v.y === "");
  const num = k => v[k] === null || v[k] === undefined || v[k] === "" ? NaN : Math.floor(Number(v[k]));
  const p = { x: num("x"), y: noHeight ? null : num("y"), z: num("z") };
  if (![p.x, p.z, noHeight ? 0 : p.y].every(Number.isFinite)) throw fail(`${name} needs ${anyHeight ? "x and z (y is optional)" : "x, y and z"}`);
  return p;
}
const point = opts => ({ def: null, read: (v, name) => readPoint(v, name, opts) });
const points = () => ({
  def: [],
  read(v, name) {
    const list = Array.isArray(v) ? v : String(v ?? "").split(/[\n;]/).filter(s => s.trim());
    return list.slice(0, 32).map(p => {
      const got = readPoint(p, name);
      if (!got) throw fail(`${name}: each chest needs x, y and z`);
      return got;
    });
  }
});

// What mining turns up that is hardly ever worth a trip. "*" stands for any text.
const JUNK = ["stone", "cobblestone", "deepslate", "cobbled_deepslate", "cobbled_deepslate_slab", "tuff", "granite", "diorite", "andesite", "calcite",
  "dirt", "coarse_dirt", "rooted_dirt", "grass_block", "podzol", "mycelium", "mud", "clay_ball", "gravel", "flint", "sand", "red_sand", "sandstone", "red_sandstone",
  "dripstone_block", "pointed_dripstone", "moss_block", "moss_carpet", "pale_moss_block", "pale_moss_carpet", "pale_hanging_moss", "azalea", "flowering_azalea", "clay", "packed_mud", "mangrove_roots", "muddy_mangrove_roots", "hanging_roots", "vine", "glow_lichen", "dead_bush", "kelp", "seagrass", "snow_block", "snowball", "netherrack", "blackstone", "basalt", "smooth_basalt", "soul_sand", "soul_soil",
  "stick", "*_sapling", "mangrove_propagule", "*_leaves", "leaf_litter", "*_seeds", "rotten_flesh", "spider_eye", "poisonous_potato"];

const FIELDS = {
  resources: names([]),
  where: oneOf("here", "here", "location", "rtp"),
  location: point({ anyHeight: true }),
  rtpCommand: command("/rtp", "/rtp"),
  nether: flag(true),           // go to the Nether for what is only found there
  netherCommand: command("", ""),
  teleportWaitSeconds: whole(10, 0, 120, { blank: 0 }),
  quantity: whole(0, 0, 1000000, { blank: 0 }),
  searchRadius: whole(64, 8, 128),
  mineMode: oneOf("xray", "xray", "legit"),
  onlyExposed: flag(false),
  explore: flag(true),
  branchY: whole(null, -64, 320, { blank: null }),
  minY: whole(null, -64, 320, { blank: null }),
  maxY: whole(null, -64, 320, { blank: null }),
  healthThreshold: whole(8, 1, 19),
  emergencyCommand: command("", ""),
  healthyAt: whole(16, 2, 20),
  regainSeconds: whole(45, 5, 600),
  eatAt: whole(14, 1, 19),
  homeMethod: oneOf("command", "command", "walk"),
  homeCommand: command("/home", ""),
  homePosition: point(),
  chestRadius: whole(8, 2, 32),
  dumpChests: points(),
  foodChests: points(),
  foodToCarry: whole(32, 0, 640, { blank: 0 }),
  keepBlocks: whole(64, 0, 576, { blank: 0 }),
  keepItems: names(["totem_of_undying"]),
  onlyWanted: flag(true),       // nothing but what the job is set to (or the request asks for) goes home
  junkItems: names(JUNK, 200),
  dropUnwanted: oneOf("full", "off", "full", "always"),
  whenFull: oneOf("home", "home", "keep"),
  noGhostBlocks: flag(true),
  avoidDanger: flag(true),
  healSeconds: whole(120, 10, 1200),
  afterHome: oneOf("start", "start", "last"),
  biomes: names([]),
  rtpIfNoneMinutes: whole(0, 0, 240, { blank: 0 }),
  homeAfter: whole(0, 0, 5000, { blank: 0 }),
  fortuneCombine: flag(true),
  fortuneMinLevel: whole(0, 0, 100, { blank: 0 }),
  fortuneMaxLevel: whole(15, 2, 50),
  fortuneCombinesPerTrip: whole(4, 1, 64)
};
const defaults = () => Object.fromEntries(Object.entries(FIELDS).map(([k, f]) => [k, structuredClone(f.def)]));

// Stored settings (possibly from an older version) with every default filled in.
function complete(stored) {
  const old = stored && typeof stored === "object" ? { ...stored } : {};
  if (old.dropUnwanted === undefined && old.tossUnwanted === false) old.dropUnwanted = "off";
  if (old.mineMode === undefined && old.onlyExposed === true) old.mineMode = "legit";
  delete old.tossUnwanted;
  const cfg = { ...defaults(), ...old };
  cfg.onlyExposed = cfg.mineMode === "legit";
  return cfg;
}

const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

// Apply user input to the current settings. Returns the new full settings.
function apply(current, input) {
  const next = { ...current };
  const given = { ...(input || {}) };
  if (given.tossUnwanted !== undefined && given.dropUnwanted === undefined) given.dropUnwanted = given.tossUnwanted ? "full" : "off";
  if (given.onlyExposed !== undefined && given.mineMode === undefined) given.mineMode = given.onlyExposed ? "legit" : "xray";
  for (const [name, field] of Object.entries(FIELDS)) if (given[name] !== undefined) next[name] = field.read(given[name], name);
  next.onlyExposed = next.mineMode === "legit";
  if (next.minY !== null && next.maxY !== null && next.minY > next.maxY) throw fail("minY can't be above maxY");
  if (next.healthyAt <= next.healthThreshold) throw fail("healthyAt must be above healthThreshold");
  // Another set of resources: what was gathered so far goes home before the new work starts.
  if (current.resources.length && !sameSet(current.resources, next.resources)) {
    const old = new Set([...(current.protect || []), ...current.resources]);
    for (const r of next.resources) old.delete(r);
    next.protect = [...old].slice(0, 64);
    next.dumpBeforeSwitch = next.protect.length > 0;
  }
  return next;
}

// The three JSON rows in core's settings table. Values are kept parsed; they are read again
// when core says settings changed, or after a second on a core that can't say.
const KEYS = { jobs: "gathering_jobs", running: "gathering_running", landings: "gathering_home_landing", fullBags: "gathering_full_bags", portals: "gathering_portals", over: "gathering_nether" };
function createStore(db, now = Date.now) {
  const cache = new Map();
  const version = () => { const v = db.settingsVersion; return typeof v === "function" ? v.call(db) : v; };
  const configs = new Map();
  function read(key) {
    const hit = cache.get(key), v = version();
    if (hit && (v !== undefined ? hit.version === v && now() - hit.at < 5000 : now() - hit.at < 1000)) return hit.value;
    let text = null, value = {};
    try { text = db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value ?? null; } catch {}
    if (hit && hit.text === text) { hit.at = now(); hit.version = v; return hit.value; }
    try { const parsed = JSON.parse(text || "{}"); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) value = parsed; } catch {}
    cache.set(key, { text, value, at: now(), version: v });
    if (key === KEYS.jobs) configs.clear();
    return value;
  }
  function write(key, value) {
    const text = JSON.stringify(value);
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, text);
    cache.set(key, { text, value, at: now(), version: version() });
    if (key === KEYS.jobs) configs.clear();
  }
  const change = (key, fn) => { cache.delete(key); const next = { ...read(key) }; fn(next); write(key, next); };
  const store = {
    config(id) {
      const jobs = read(KEYS.jobs);
      let cfg = configs.get(String(id));
      if (!cfg) configs.set(String(id), cfg = complete(jobs[id]));
      return cfg;
    },
    save(id, cfg) { change(KEYS.jobs, all => { all[id] = cfg; }); return store.config(id); },
    update(id, input) { cache.delete(KEYS.jobs); return store.save(id, apply(store.config(id), input)); },
    // Up to 2.0.11 "go home after N items" could be set without showing on the page, and bots went
    // home with a tenth of a bag. Cleared once; what is set from now on counts. Returns how many had it.
    clearOldHomeAfter() {
      if (read(KEYS.fullBags).done) return 0;
      const had = Object.entries(read(KEYS.jobs)).filter(([, c]) => c?.homeAfter > 0).map(([id]) => id);
      if (had.length) change(KEYS.jobs, all => { for (const id of had) all[id] = { ...all[id], homeAfter: 0 }; });
      write(KEYS.fullBags, { done: true });
      return had.length;
    },
    // After a trip that left nothing behind there is no old haul to protect any more.
    clearSwitch(id) {
      const { protect, dumpBeforeSwitch, ...rest } = store.config(id);
      if (protect !== undefined || dumpBeforeSwitch !== undefined) store.save(id, rest);
    },
    isSet: id => !!read(KEYS.jobs)[id],
    isOn: id => !!read(KEYS.running)[id],
    setOn(id, on) { change(KEYS.running, all => { if (on) all[id] = true; else delete all[id]; }); },
    // Storage's own trash rules: how many plain items of a kind it keeps, null without a rule.
    trashLimit(name) {
      const t = read("storage_trash"), rule = t.enabled === true && Array.isArray(t.rules) ? t.rules.find(r => r?.match === "plain" && r.name === name) : null;
      return rule && Number.isFinite(Number(rule.keep)) ? Number(rule.keep) : null;
    },
    // What the Auto anvil last saw in an enchantment's chest ({ books, at }), and the server's enchantment names.
    anvilSeen: name => read("anvil_chest_seen")[name] || null,
    enchantments() { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key='librarian_registry'").get()?.value || "null") || undefined; } catch { return undefined; } },
    landing(id) { const p = read(KEYS.landings)[id]; return p && [p.x, p.y, p.z].every(Number.isFinite) ? p : null; },
    setLanding(id, p, world = null) {
      const r = { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z), ...(world && world !== "overworld" ? { world } : {}) };
      // Bases can be far out; beyond the world's edge is garbage.
      if (![r.x, r.y, r.z].every(Number.isFinite) || Math.abs(r.x) > 3.2e7 || Math.abs(r.z) > 3.2e7 || Math.abs(r.y) > 2048) return false;
      change(KEYS.landings, all => { all[id] = r; });
      return true;
    },
    // Portals the bots went through, both ends, newest first. For the way back, and for a next time.
    portals: world => (read(KEYS.portals).list || []).filter(p => p.world === world),
    addPortal(p) { change(KEYS.portals, all => { all.list = [p, ...(all.list || []).filter(o => o.world !== p.world || Math.hypot(o.x - p.x, o.y - p.y, o.z - p.z) > 6)].slice(0, 60); }); },
    dropPortal(world, p) { change(KEYS.portals, all => { all.list = (all.list || []).filter(o => o.world !== world || Math.hypot(o.x - p.x, o.y - p.y, o.z - p.z) > 6); }); },
    // This bot went to the Nether for something, so it doesn't belong there. Kept, as a restart may find it over there.
    isOver: id => !!read(KEYS.over)[id],
    setOver(id, on) { if (!!read(KEYS.over)[id] !== !!on) change(KEYS.over, all => { if (on) all[id] = true; else delete all[id]; }); },
    isFishing(id) { return !!read("fishing_bots")[id]; }
  };
  return store;
}

// The storage plugin's chest list, by role. Read at most every 5 s; no table means no chests.
// A bot of a storage of its own (core rc.121) only gets that one's.
function createChestList(db, now = Date.now) {
  let at = 0, rows = [];
  return (role, id = null) => {
    const S = globalThis.TorikBotShared?.storages;
    if (id != null && S?.idOf(id) != null) { try { return S.db(id).prepare("SELECT x,y,z,role FROM chests WHERE enabled=1 AND role=?").all(role); } catch { return []; } }
    if (!at || now() - at > 5000) {
      at = now();
      try { rows = db.prepare("SELECT x,y,z,role FROM chests WHERE enabled=1 AND role IN ('dropoff','food')").all(); } catch { rows = []; }
    }
    // Without the storage plugin, core knows which chests the owner picked to put things into.
    const picked = role === "dropoff" ? globalThis.TorikBotShared?.storage?.putChests?.() : null;
    return picked || rows.filter(r => r.role === role);
  };
}

module.exports = { FIELDS, readPoint, defaults, complete, apply, createStore, createChestList };
