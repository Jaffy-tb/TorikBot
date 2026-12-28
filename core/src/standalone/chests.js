// "Your chests": what the plugins take items from and put items into when the storage plugin
// isn't used. The owner picks the chests on the Your chests page. It answers to
// TorikBotShared.storage like the storage plugin does (basic: true), so a plugin works the same
// way with either. No sorting, no deliveries, no shulker unpacking: a bot opens the chest itself.
//
// The chests are kept in the storage plugin's own tables (same columns), so adding the storage
// plugin later starts with them. Roles: "storage" = take from, "dropoff" = put into, "food" =
// food for the bots. A chest used for both is "storage" and is listed in the your_chests setting.
const { Vec3 } = require("vec3");
const customItems = require("../shared/custom-items");
const { plain } = require("../shared/clicks");
const { titleText } = require("../shared/chest-title");
const openLib = require("../shared/open");
const { walker, holdSafe } = require("../shared/hands");
const enchants = require("../shared/enchants");
const containers = require("../shared/containers");
const speed = require("../bot/speed");

const USES = ["take", "put", "both", "food"];
const ROLE = { take: "storage", both: "storage", put: "dropoff", food: "food" };
const KINDS = ["chest", "trapped_chest", "barrel"];
const MAX = 200, LOOKS = 12, FRESH_MS = 10 * 60000, REACH = 128;
const DEFAULTS = { both: [], homeCommand: "/home", homeWhenFull: true };
const fail = (status, message) => Object.assign(new Error(message), { status });
const label = c => c.detected_name || c.name;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chests (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, z INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'storage', enabled INTEGER NOT NULL DEFAULT 1, last_scanned_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(x,y,z));
CREATE TABLE IF NOT EXISTS chest_contents (chest_id INTEGER NOT NULL REFERENCES chests(id) ON DELETE CASCADE, slot INTEGER NOT NULL, fingerprint TEXT NOT NULL,
  item_name TEXT NOT NULL, display_name TEXT, item_json TEXT NOT NULL, count INTEGER NOT NULL, observed_at TEXT NOT NULL, PRIMARY KEY(chest_id, slot));
CREATE TABLE IF NOT EXISTS shulker_contents (chest_id INTEGER NOT NULL REFERENCES chests(id) ON DELETE CASCADE, slot INTEGER NOT NULL, inner_slot INTEGER NOT NULL,
  box_fingerprint TEXT NOT NULL, group_key TEXT NOT NULL, fingerprint TEXT NOT NULL, item_name TEXT NOT NULL, display_name TEXT, item_json TEXT NOT NULL,
  count INTEGER NOT NULL, observed_at TEXT NOT NULL, PRIMARY KEY(chest_id, slot, inner_slot));
CREATE INDEX IF NOT EXISTS idx_contents_item_name ON chest_contents(item_name);`;
const COLUMNS = { detected_name: "TEXT", slot_count: "INTEGER", block_type: "TEXT", role_manual: "INTEGER NOT NULL DEFAULT 1" };

// What the index keeps of an item: the fields the plugins read from a storage index row.
function describe(item, registry) {
  const components = JSON.parse(JSON.stringify(item.components || [], (k, v) => typeof v === "bigint" ? v.toString() : v instanceof Map ? Object.fromEntries(v) : v));
  const text = v => titleText(v) || "";
  let list = []; try { list = enchants.of({ registry }, item).filter(e => e.name).map(e => ({ name: e.name, level: e.lvl })); } catch {}
  const customName = text(components.find(c => /(^|:)custom_name$/.test(c?.type))?.data ?? item.customName ?? null) || null;
  let lore = []; try { lore = [].concat(item.customLore || []).map(text); } catch {}
  return { name: item.name, displayName: customName || item.displayName || item.name, customName, count: item.count, stackSize: item.stackSize || 64,
    damage: item.durabilityUsed ?? null, maxDurability: item.maxDurability ?? null, components, lore, enchants: list,
    enchanted: list.length > 0 || item.name === "enchanted_book", plain: plain(item) };
}

// A row the storage plugin wrote before it was switched off doesn't say whether the item is plain.
const plainRow = d => !d.customName && !d.lore?.length && !d.enchants?.length && !d.enchanted && (d.components || []).every(c => /(^|:)(damage|repair_cost)$/.test(c?.type || ""));

// Settings of the Your chests page: the home command, and which chests are for both.
function settingsOf(db) {
  const get = () => { try { return { ...DEFAULTS, ...JSON.parse(db.prepare("SELECT value FROM settings WHERE key='your_chests'").get()?.value || "{}") }; } catch { return { ...DEFAULTS }; } };
  const save = next => { db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('your_chests',?)").run(JSON.stringify(next)); return next; };
  function set(input) {
    const next = get();
    if (input.homeCommand !== undefined) {
      const v = String(input.homeCommand).trim();
      if (v && (!v.startsWith("/") || v.length > 100)) throw fail(400, "The home command starts with /, like /home. Leave it empty if the bots don't have one.");
      next.homeCommand = v;
    }
    if (input.homeWhenFull !== undefined) next.homeWhenFull = !!input.homeWhenFull;
    return save(next);
  }
  return { get, set, save };
}

function create({ db, bots, goals, log = () => {}, now = Date.now, freshMs = FRESH_MS, open = openLib.openChest }) {
  db.exec(SCHEMA);
  const have = new Set(db.prepare("PRAGMA table_info(chests)").all().map(c => c.name));
  for (const [name, type] of Object.entries(COLUMNS)) if (!have.has(name)) db.exec(`ALTER TABLE chests ADD COLUMN ${name} ${type}`);

  // ---- The list ----
  const { get: config, save } = settingsOf(db);
  const rows = () => db.prepare("SELECT * FROM chests WHERE enabled=1 AND role IN ('storage','dropoff','food') ORDER BY id").all();
  const useOf = (c, both = new Set(config().both)) => c.role === "dropoff" ? "put" : c.role === "food" ? "food" : both.has(c.id) ? "both" : "take";
  function list() {
    const both = new Set(config().both), used = new Map(db.prepare("SELECT chest_id, COUNT(*) AS n FROM chest_contents GROUP BY chest_id").all().map(r => [r.chest_id, r.n]));
    return rows().map(c => ({ ...c, use: useOf(c, both), used: used.get(c.id) || 0 }));
  }
  const takeFrom = () => list().filter(c => c.use === "take" || c.use === "both");
  const putInto = () => list().filter(c => c.use === "put" || c.use === "both");
  function setUse(id, use) {
    if (!USES.includes(use)) throw fail(400, "Pick what the chest is for");
    if (!db.prepare("UPDATE chests SET role=?, role_manual=1 WHERE id=?").run(ROLE[use], id).changes) throw fail(404, "No such chest");
    const c = config(); save({ ...c, both: [...c.both.filter(x => x !== id), ...(use === "both" ? [id] : [])] });
  }
  function add({ x, y, z, use = "both", name }) {
    const p = [x, y, z].map(v => v === "" || v == null ? NaN : Math.floor(Number(v)));
    if (!p.every(Number.isSafeInteger)) throw fail(400, "Fill in numbers for x, y and z");
    if (!USES.includes(use)) throw fail(400, "Pick what the chest is for");
    // Both halves of a double chest are one chest.
    const other = halvesAt(p).find(q => rowAt(q));
    const known = rowAt(p) || (other && rowAt(other));
    if (!known && list().length >= MAX) throw fail(400, `At most ${MAX} chests`);
    const text = String(name || "").trim().slice(0, 50) || `Chest at ${p.join(", ")}`;
    if (known) db.prepare("UPDATE chests SET enabled=1, name=CASE WHEN ?='' THEN name ELSE ? END WHERE id=?").run(String(name || "").trim(), text, known.id);
    const id = known ? known.id : Number(db.prepare("INSERT INTO chests(name,x,y,z,role,role_manual) VALUES(?,?,?,?,?,1)").run(text, ...p, ROLE[use]).lastInsertRowid);
    setUse(id, use);
    return id;
  }
  function remove(id) {
    db.prepare("DELETE FROM chest_contents WHERE chest_id=?").run(id); db.prepare("DELETE FROM shulker_contents WHERE chest_id=?").run(id);
    if (!db.prepare("DELETE FROM chests WHERE id=?").run(id).changes) throw fail(404, "No such chest");
    const c = config(); save({ ...c, both: c.both.filter(x => x !== id) });
  }
  const contents = id => db.prepare("SELECT display_name AS label, item_name AS name, SUM(count) AS count FROM chest_contents WHERE chest_id=? GROUP BY item_name, display_name ORDER BY count DESC").all(id);
  const rowAt = ([x, y, z]) => db.prepare("SELECT * FROM chests WHERE x=? AND y=? AND z=?").get(x, y, z) || null;
  function halvesAt(p, only = null) {
    for (const bot of only ? [only] : online()) {
      try { const at = new Vec3(...p); if (bot.blockAt(at)) return openLib.halves(bot, at).map(b => [b.position.x, b.position.y, b.position.z]); } catch {}
    }
    return [];
  }
  const online = () => bots.list().map(b => bots.get(b.id)?.getBot?.()).filter(b => b?.entity);

  // ---- What the chests hold ----
  function write(chest, items, registry, extra = {}) {
    const at = new Date(now()).toISOString();
    db.transaction(() => {
      db.prepare("DELETE FROM chest_contents WHERE chest_id=?").run(chest.id);
      db.prepare("DELETE FROM shulker_contents WHERE chest_id=?").run(chest.id);
      const put = db.prepare("INSERT OR REPLACE INTO chest_contents(chest_id,slot,fingerprint,item_name,display_name,item_json,count,observed_at) VALUES(?,?,?,?,?,?,?,?)");
      for (const i of items) {
        if (!i?.name || !(i.count > 0) || !Number.isInteger(i.slot)) continue;
        const d = describe(i, registry);
        put.run(chest.id, i.slot, `${i.name}|${d.plain ? "plain" : JSON.stringify(d.components)}`, i.name, d.displayName, JSON.stringify(d), i.count, at);
      }
      db.prepare("UPDATE chests SET last_scanned_at=?, slot_count=COALESCE(?,slot_count), detected_name=CASE WHEN ? THEN ? ELSE detected_name END, block_type=COALESCE(?,block_type) WHERE id=?")
        .run(at, extra.slots ?? null, extra.title === undefined ? 0 : 1, extra.title || null, extra.block ?? null, chest.id);
    })();
  }
  // Any bot that closes one of the chests, for any reason, brings its contents up to date.
  const unwatch = containers.on("closed", e => {
    const p = [e.pos.x, e.pos.y, e.pos.z];
    const chest = rowAt(p) || halvesAt(p, e.bot).map(rowAt).find(Boolean);
    // Mineflayer calls an unnamed chest "Chest" or by its language key: that isn't a name.
    const named = e.title && !/^(chest|large chest|barrel|trapped chest|container\..*)$/i.test(e.title) ? e.title : null;
    if (chest) write(chest, e.items, e.bot.registry, { slots: e.slots, title: named, block: e.block });
  });
  function reportContents(chestId, items, { registry = null } = {}) {
    const chest = db.prepare("SELECT * FROM chests WHERE id=?").get(Number(chestId));
    if (!chest) throw Error(`Chest #${chestId} is not on the Your chests page`);
    const count = () => { const m = new Map(); for (const r of db.prepare("SELECT item_name, SUM(count) AS n FROM chest_contents WHERE chest_id=? GROUP BY item_name").all(chest.id)) m.set(r.item_name, r.n); return m; };
    const before = count(); write(chest, items, registry); const after = count(), removed = {}, added = {};
    for (const n of new Set([...before.keys(), ...after.keys()])) { const d = (after.get(n) || 0) - (before.get(n) || 0); if (d < 0) removed[n] = -d; else if (d) added[n] = d; }
    return { chest: chest.id, removed, added };
  }

  function rowsOf(name, chests) {
    const byId = new Map(chests.map(c => [c.id, c])), key = customItems.isKey(name) ? String(name) : null;
    if (!byId.size || (!key && String(name).includes(":"))) return [];
    return (key ? customItems.basesOf(key) : [String(name)]).flatMap(b => db.prepare("SELECT chest_id,slot,count,fingerprint,item_json FROM chest_contents WHERE item_name=?").all(b))
      .filter(r => byId.has(r.chest_id))
      .map(r => { let d = {}; try { d = JSON.parse(r.item_json); } catch {} return { chest: byId.get(r.chest_id), slot: r.slot, count: r.count, fingerprint: r.fingerprint, plain: d.plain ?? plainRow(d), key: !!key && customItems.matchesDesc(d, key), desc: d }; })
      .filter(r => !key || r.key);
  }
  function sources(name, { plain = true, chestIds = null } = {}) {
    const ids = chestIds == null ? null : new Set([].concat(chestIds).map(Number));
    return rowsOf(name, ids ? list().filter(c => ids.has(c.id)) : takeFrom()).filter(r => r.key || !plain || r.plain);
  }
  const sum = list => list.reduce((n, r) => n + r.count, 0);
  const stock = (name, opts) => sum(sources(name, opts));
  const totals = name => sum(rowsOf(name, list().filter(c => c.use !== "food")));
  const isFull = c => c.slot_count > 0 && c.used >= c.slot_count;
  // The chest to put things in: the nearest one with a free slot, else the nearest.
  function dropoffChest(bot) {
    const p = bot?.entity?.position, far = c => p ? Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z) : 0;
    return putInto().sort((a, b) => Number(isFull(a)) - Number(isFull(b)) || far(a) - far(b))[0] || null;
  }

  // ---- Looking inside ----
  const stale = (maxAgeMs = freshMs) => list().filter(c => !c.last_scanned_at || now() - Date.parse(c.last_scanned_at) > maxAgeMs);
  // Open the chests nobody looked into lately (someone may have filled them), so a job plans with
  // what is really there. Plugins call this before they plan. Only chests within reach of the
  // bot, a dozen at most, the ones waiting longest first. A chest that won't open rests a while.
  const looking = new Map(), resting = new Map();
  const reach = (bot, maxAgeMs) => stale(maxAgeMs).filter(c => bot.entity.position.distanceTo(new Vec3(c.x, c.y, c.z)) <= REACH && (resting.get(c.id) || 0) < now());
  // For jobs that only start when the chests hold something (crafting and smelting rules).
  const unseen = () => list().filter(c => !c.last_scanned_at && c.use !== "put").length;
  const needsLook = bot => !!bot?.entity && reach(bot).length > 0;
  function refresh(bot, opts = {}) {
    if (!bot?.entity) return Promise.resolve({ looked: 0, problems: [] });
    if (!looking.has(bot)) looking.set(bot, look(bot, opts).finally(() => looking.delete(bot)));
    return looking.get(bot);
  }
  async function look(bot, { walk = walker(bot), check = () => {}, say = () => {}, maxAgeMs = freshMs, all = false } = {}) {
    const far = c => bot.entity.position.distanceTo(new Vec3(c.x, c.y, c.z));
    if (all) resting.clear();
    const todo = reach(bot, maxAgeMs)
      .sort((a, b) => String(a.last_scanned_at || "").localeCompare(String(b.last_scanned_at || ""))).slice(0, all ? MAX : LOOKS).sort((a, b) => far(a) - far(b));
    const problems = []; let looked = 0;
    for (const c of todo) {
      check();
      let w = null;
      try {
        const p = new Vec3(c.x, c.y, c.z);
        if (far(c) > 6) { try { await walk(new goals.GoalNear(c.x, c.y, c.z, 3), label(c), 60000); } catch {} }
        check();
        await holdSafe(bot);
        w = await open(bot, p, { goals, walk, say: () => {}, label: `the chest at ${c.x}, ${c.y}, ${c.z}` });
        write(c, w.slots.slice(0, w.inventoryStart).map((it, slot) => it && Object.assign(Object.create(it), { slot })).filter(Boolean), bot.registry, { slots: w.inventoryStart });
        resting.delete(c.id); looked++;
      } catch (e) {
        if (e?.name === "CancelledError" || e?.cancelled || !bot.entity) throw e;
        check();
        resting.set(c.id, now() + freshMs); problems.push(`${label(c)}: ${e.message}`);
      } finally { if (w) { try { bot.closeWindow(w); } catch {} await speed.wait(bot, "window", 250); } }
    }
    if (problems.length) { say(`couldn't look into ${problems.slice(0, 2).join("; ")}`, "alert"); log("warn", `Your chests: couldn't look into ${problems.join("; ")}`); }
    return { looked, problems };
  }
  // Chests and barrels near a bot that aren't on the list yet, nearest first.
  function findNear(bot, radius = 16) {
    if (!bot?.entity) throw fail(409, "That bot isn't in the game right now");
    const ids = KINDS.map(n => bot.registry.blocksByName[n]?.id).filter(id => id !== undefined), seen = new Set(), out = [];
    for (const p of bot.findBlocks({ matching: ids, maxDistance: Math.max(4, Math.min(48, Number(radius) || 16)), count: 200 })) {
      const both = halvesAt([p.x, p.y, p.z], bot); if (!both.length) both.push([p.x, p.y, p.z]);
      if (both.some(q => seen.has(q.join()))) continue;
      for (const q of both) seen.add(q.join());
      if (!both.some(q => { const r = rowAt(q); return r && r.enabled; })) out.push({ x: p.x, y: p.y, z: p.z, block: bot.blockAt(p)?.name, double: both.length > 1 });
    }
    return out;
  }

  const needsStorage = what => () => { throw Error(`${what} needs the storage plugin. Without it, bots take items from Your chests themselves`); };
  const api = { version: 3, basic: true, customKeys: true, sources, stock, totals, dropoffChest, reportContents, refresh, needsLook, unseen,
    putChests: () => putInto().map(c => ({ id: c.id, x: c.x, y: c.y, z: c.z, name: label(c), pri: isFull(c) ? 1 : 0 })),
    accepts: (bot, p) => { const at = [p.x, p.y, p.z], mine = new Set(putInto().map(c => `${c.x},${c.y},${c.z}`)); return mine.has(at.join()) || halvesAt(at, bot).some(q => mine.has(q.join())); },
    dumpName: () => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key='inventory_drop_config'").get()?.value || "{}").dumpChestName; } catch { return ""; } },
    boxedSources: () => [], bringToChests: () => [], hasHold: () => false, storageBot: () => null, plainItem: plain,
    withdraw: needsStorage("Taking items out this way"), deliver: needsStorage("A delivery") };
  return { api, list, contents, add, remove, setUse, refresh, findNear, stale, stop: unwatch, USES };
}
module.exports = { create, describe, settingsOf };
