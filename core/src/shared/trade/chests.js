// Shared by the trading and librarian plugins (core/src/shared/trade, via ctx.lib.trade).
// Chest trips: take the trade item out of the supply chests, and put the output into a
// chest found BY NAME ("Emeralds", or the storage bot's "dumpchest"). A named chest's
// title is read every time it opens, and nothing goes into a chest with another name.
const { Vec3 } = require("vec3");
const { openChest, halves } = require("../open");
const { titleMatches, titleText } = require("../chest-title");
const inv = require("./inventory");
const CONTAINERS = ["chest", "trapped_chest", "barrel"];
const fmt = p => `${p.x}, ${p.y}, ${p.z}`;

// Walk next to a chest, open it (title checked when `name` is given) and run fn(window).
// Returns { matched, title, value }. Throws with the reason when it can't open it.
// "2 apples", "1 apple", "2 netherite_boots".
const many = (name, n = 2) => n === 1 || /s$/.test(name) ? name : `${name}s`;
// Without the storage plugin (core/src/standalone), the chests the owner picked to put items into
// on the Your chests page stand in for the dump chest, whatever their name is.
// For a bot of a storage of its own (core/src/storages) its own Drop-Off chests do, never the main dump chest.
const ofOwn = bot => { try { const s = globalThis.TorikBotShared?.storages; return s?.dumpOf?.(s.idOfBot(bot)) || null; } catch { return null; } };
const yourChests = bot => { const own = bot && ofOwn(bot); if (own) return own; const s = globalThis.TorikBotShared?.storage; return s?.basic ? s : null; };
// Such a bot only takes from and puts into its own storage, whatever a plugin asks for. null: go ahead.
function foreign(bot, api) {
  try { const s = globalThis.TorikBotShared?.storages, id = s?.idOfBot(bot); return id != null && s.idOf(id) != null && s.shared(id).storage !== api ? "this bot belongs to another storage" : null; } catch { return null; }
}
const isDump = name => ["dumpchest", squash(yourChests()?.dumpName?.() || ""), squash(globalThis.TorikBotShared?.homeDump?.namedChest?.() || "")].includes(squash(name));
const yourChest = (bot, pos, name) => !!yourChests(bot) && isDump(name) && yourChests(bot).accepts(bot, pos);
async function useChest(bot, p, { goals, walk, say = () => {}, name = null, label, alsoHold }, fn) {
  const pos = new Vec3(p.x, p.y, p.z);
  label = label || `${name ? `"${name}" ` : ""}chest at ${fmt(pos)}`;
  // Far away: walk close first (GoalNear, not "stand next to it": chests can sit up to
  // 3 blocks above the floor, which no spot next to the block reaches). Close enough or not,
  // openChest then finds a standing spot or clicks within reach, and says why if it can't.
  if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 6) {
    const d = bot.entity.position.distanceTo(pos);
    try { await walk(new goals.GoalNear(pos.x, pos.y, pos.z, 3), label, Math.max(60000, d * 1500)); }
    catch (e) { say(`walking to the ${label}: ${e.message}; trying to open it from here`, "info"); }
  }
  const block = bot.blockAt(pos);
  if (block && !CONTAINERS.includes(block.name)) throw new Error(`there's no chest at ${fmt(pos)} (found ${block.name})`);
  await inv.holdSafeItem(bot, { alsoOk: alsoHold });
  const w = await openChest(bot, pos, { goals, walk, say, label });
  try {
    if (name && !titleMatches(w.title, name) && !yourChest(bot, pos, name)) return { matched: false, title: titleText(w.title) };
    return { matched: true, value: await fn(w) };
  } finally { inv.closeWin(bot, w); await inv.wait(250); }
}

// Known spots, nearest first, within `search` blocks; loaded spots that aren't chests are skipped.
function targets(bot, list, search) {
  const me = bot.entity.position, seen = new Set();
  return (list || []).filter(Boolean).map(c => Object.assign(new Vec3(c.x, c.y, c.z), { pri: c.pri ?? 1 }))
    .filter(p => { const k = p.toString(); if (seen.has(k)) return false; seen.add(k); return p.distanceTo(me) <= search; })
    .filter(p => { const b = bot.blockAt?.(p); return !b || CONTAINERS.includes(b.name); })
    .sort((a, b) => a.pri - b.pri || a.distanceTo(me) - b.distanceTo(me));
}
// Containers close to the bot it hasn't tried (to find a named chest nobody has recorded yet).
function nearbyContainers(bot, radius, skip) {
  const ids = CONTAINERS.map(n => bot.registry?.blocksByName?.[n]?.id).filter(id => id != null);
  if (!ids.length || typeof bot.findBlocks !== "function") return [];
  const me = bot.entity.position;
  return bot.findBlocks({ matching: ids, maxDistance: radius, count: 48 }).filter(p => !skip.has(p.toString()))
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
}

// Run fn(window) on the chest called `name`: known spots first, then (only if none is
// known) the containers within probeRadius, nearest first. Remembers where it was found.
// fn returns { done } to stop early. Returns { found, results, problems }.
async function withNamedChest(bot, { name, known = [], search = 256, probeRadius = 16, probeMax = 16, remember = () => {}, forget = () => {}, ...opts }, fn) {
  const problems = [], tried = new Set(); let found = null; const results = [];
  const attempt = async (p, probing) => {
    tried.add(p.toString());
    try {
      const r = await useChest(bot, p, { ...opts, name, say: probing ? () => {} : opts.say }, fn);
      if (!r.matched) { if (!probing) { problems.push(`the chest at ${fmt(p)} is ${r.title ? `named "${r.title}"` : "not named"}, not "${name}"`); forget(name, p); } return false; }
      found = p; remember(name, { x: p.x, y: p.y, z: p.z }); results.push(r.value);
      return !!r.value?.done;
    } catch (e) { if (!probing) problems.push(e.message); return false; }
  };
  const own = isDump(name) ? ofOwn(bot) : null, list = targets(bot, own ? own.putChests() : yourChests() && isDump(name) ? [...yourChests().putChests(), ...known] : known, search);
  for (const p of list) { opts.check?.(); if (await attempt(p, false)) return { found, results, problems }; }
  if (!found && own) problems.push(list.length ? "none of the Drop-Off chests could be used" : `no Drop-Off chest of this bot's storage within ${search} blocks`);
  else if (!found) {
    const near = nearbyContainers(bot, probeRadius, tried).slice(0, probeMax);
    if (near.length) opts.say?.(`looking for the chest named "${name}" among ${near.length} chests nearby`, "info");
    for (const p of near) { opts.check?.(); await attempt(p, true); if (found) break; }
    if (!found && yourChests() && isDump(name)) problems.push(list.length ? "none of the chests to put items into could be used" : `no chest to put items into within ${search} blocks. Pick one on the Your chests page`);
    else if (!found) problems.push(`no chest named "${name}" ${list.length ? "at the known spots or " : ""}within ${probeRadius} blocks of ${fmt(bot.entity.position.floored())}`);
  }
  return { found, results, problems };
}

// Put every stack that pick(item) says into the chest called `name`.
async function depositNamed(bot, { pick, ...opts }) {
  const total = () => bot.inventory.items().filter(pick).reduce((n, i) => n + i.count, 0);
  const start = total();
  if (!start) return { stored: 0, left: 0, problems: [] };
  const r = await withNamedChest(bot, opts, async w => { await inv.putIntoChest(bot, w, pick, { check: opts.check }); return { done: !total() }; });
  const left = total();
  return { stored: start - left, left, found: r.found, problems: r.problems };
}

// Take `item` from the supply chests (nearest first) until the inventory has keepFree
// empty slots left or `max` more arrived. Returns { taken, problems, empty: [spots with none] }.
async function takeFromSupply(bot, { chests, item, keepFree = 3, max = Infinity, ...opts }) {
  let taken = 0; const problems = [], empty = [], done = new Set();
  for (const p of targets(bot, chests, 100000)) {
    opts.check?.();
    // Both halves of a double chest are one inventory: open it once.
    if (done.has(p.toString())) continue;
    for (const b of halves(bot, p)) done.add(b.position.toString());
    done.add(p.toString());
    if (taken >= max || inv.emptyInventorySlots(bot) <= keepFree) break;
    try {
      const r = await useChest(bot, p, { ...opts, label: `supply chest at ${fmt(p)}` }, w => inv.takeFromChest(bot, w, item, { keepFree, check: opts.check, max: max - taken }));
      taken += r.value || 0;
      if (!r.value) empty.push(fmt(p));
    } catch (e) { problems.push(e.message); }
  }
  return { taken, problems, empty };
}

// Take `need` of `item` out of the storage network: the bot walks to the Storage chests that
// hold it (nearest first), takes it itself, and hands each chest's live contents to the
// storage plugin before closing it (api.reportContents), so storage counts are right at once.
// pick(item) limits which stacks it takes (default: plain ones); `chests` replaces the
// storage index's list of chests to visit. Returns { got, problems }.
// (Moved here from the librarian plugin in core rc.46; the anvil plugin uses it too.)
// item may be a custom key ("projecte:red_matter", storage 1.21.1+): the chests holding it are
// looked up by key and stacks of its base item that match are taken. exact: never more than need.
async function takeFromNetwork(bot, { api, item, need, pick = null, chests = null, goals, walk, say = () => {}, check = () => {}, by = "plugin", alsoHold, keepFree = 1, maxVisits = 20, exact = false }) {
  if (bot.torikAlone?.() && api !== bot.torikStorage?.()) return { got: 0, problems: ["this bot is on its own and doesn't use storage"] };
  const ci = require("../custom-items");
  // Your chests: look into the ones nobody opened lately before counting on them.
  if (!chests && api.refresh && !foreign(bot, api)) await api.refresh(bot, { goals, walk, say, check });
  if (ci.isKey(item)) { const p0 = pick; pick = it => ci.matches(it, item) && (!p0 || p0(it)); }
  let got = 0; const seen = new Set(), problems = [], why = foreign(bot, api); if (why) return { got, problems: [why] };
  const dist = (a, me) => Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z);
  for (let visits = 0; got < need && visits < maxVisits; visits++) {
    check();
    if (inv.emptyInventorySlots(bot) <= keepFree) { problems.push(`inventory full while taking ${many(item)} from storage`); break; }
    const me = bot.entity.position;
    const list = (chests || api.sources(item, { plain: !pick || ci.isKey(item) }).map(r => r.chest)).filter(c => c && !seen.has(c.id));
    if (!list.length) break;
    const chest = list.sort((a, b) => dist(a, me) - dist(b, me))[0];
    seen.add(chest.id);
    const name = chest.detected_name || chest.name || `storage chest #${chest.id}`;
    say(`taking ${need - got} ${many(ci.labelOf(item), need - got)} from "${name}" at ${fmt(chest)}`, "info");
    try {
      // openChest walks there itself: standing spots, then close by, then a click within reach.
      await inv.holdSafeItem(bot, { alsoOk: alsoHold });
      const w = await openChest(bot, new Vec3(chest.x, chest.y, chest.z), { goals, walk, say, label: `storage chest "${name}" at ${fmt(chest)}` });
      try { got += await inv.takeFromChest(bot, w, item, { keepFree, check, max: need - got, pick, exact }); }
      finally {
        try { if (bot.currentWindow === w) api.reportContents(chest.id, w.slots.slice(0, w.inventoryStart).map((it, slot) => it && { ...it, slot }).filter(Boolean), { by, registry: bot.registry }); }
        catch (e) { say(`couldn't update the storage counts for "${name}": ${e.message}`, "alert"); }
        inv.closeWin(bot, w); await inv.wait(250);
      }
    } catch (e) { if (e?.name === "CancelledError") throw e; problems.push(`couldn't take ${many(item)} from "${name}": ${e.message}`); }
  }
  return { got, problems };
}

// The other way round: put items straight into storage chests that already hold them (and
// have a free slot), telling the storage plugin what each chest holds before closing it.
// For when the Drop-Off dumpchest is full (the owner, 2026-12-16: the librarian bot was left
// carrying 1600 emeralds). pick(item) chooses the stacks; item = the name storage looks up.
// Returns { stored, left, problems }.
async function putIntoNetwork(bot, { api, item, pick, goals, walk, say = () => {}, check = () => {}, by = "plugin", alsoHold, maxVisits = 8 }) {
  const total = () => bot.inventory.items().filter(pick).reduce((n, i) => n + i.count, 0);
  const start = total(), problems = [], seen = new Set();
  if (!start || !api?.sources || typeof api.reportContents !== "function") return { stored: 0, left: start, problems: start ? ["the storage plugin can't take items straight into its chests"] : [] };
  const why = foreign(bot, api); if (why) return { stored: 0, left: start, problems: [why] };
  const dist = (a, me) => Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z);
  for (let visits = 0; total() > 0 && visits < maxVisits; visits++) {
    check();
    const me = bot.entity.position;
    const rows = (() => { try { return api.sources(item, { plain: false }); } catch { return []; } })();
    const list = [...new Map(rows.map(r => [r.chest?.id, r.chest])).values()].filter(c => c && !seen.has(c.id));
    if (!list.length) break;
    const chest = list.sort((a, b) => dist(a, me) - dist(b, me))[0];
    seen.add(chest.id);
    const name = chest.detected_name || chest.name || `storage chest #${chest.id}`;
    try {
      await inv.holdSafeItem(bot, { alsoOk: alsoHold });
      const w = await openChest(bot, new Vec3(chest.x, chest.y, chest.z), { goals, walk, say, label: `storage chest "${name}" at ${fmt(chest)}` });
      try {
        const n = await inv.putIntoChest(bot, w, pick, { check });
        if (n) say(`put ${n} ${many(item, n)} into storage chest "${name}" at ${fmt(chest)}`, "info");
      } finally {
        try { if (bot.currentWindow === w) api.reportContents(chest.id, w.slots.slice(0, w.inventoryStart).map((it, slot) => it && { ...it, slot }).filter(Boolean), { by, registry: bot.registry }); }
        catch (e) { say(`couldn't update the storage counts for "${name}": ${e.message}`, "alert"); }
        inv.closeWin(bot, w); await inv.wait(250);
      }
    } catch (e) { if (e?.name === "CancelledError") throw e; problems.push(`couldn't put ${many(item)} into "${name}": ${e.message}`); }
  }
  const left = total();
  if (left) problems.push(`${left} ${many(item, left)} found no room in the storage chests that hold ${many(item)}`);
  return { stored: start - left, left, problems };
}

// Where chests with this name are, best first: the storage plugin's scanned names (Drop-Off
// first), the Drop inventory plugin's remembered spots, then `own` ({ name: [spots] }, the
// calling plugin's remembered ones). db is core's database. [{ x, y, z, pri }].
const squash = s => String(s || "").replace(/§[0-9a-fk-or]/gi, "").toLowerCase().replace(/[\s_-]+/g, "");
function setting(db, key) { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } }
function namedSpots(db, name, own = {}) {
  const want = squash(name), out = [];
  if (yourChests() && isDump(name)) out.push(...yourChests().putChests());
  const hasTable = t => { try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t); } catch { return false; } };
  if (hasTable("chests")) {
    try { for (const c of db.prepare("SELECT x,y,z,role,name,detected_name FROM chests WHERE enabled=1").all()) if (squash(c.detected_name) === want || squash(c.name) === want) out.push({ x: c.x, y: c.y, z: c.z, pri: c.role === "dropoff" ? 0 : 1 }); } catch {}
  }
  const drop = setting(db, "inventory_drop_named_chests") || {};
  for (const p of drop[want] || []) out.push({ ...p, pri: 2 });
  for (const p of own[String(name).toLowerCase()] || []) out.push({ ...p, pri: 2 });
  return out;
}
// Storage index rows of one item (read-only, for plugins that look at what storage holds):
// [{ chest: { id, x, y, z, name, detected_name }, slot, count, item }], item = the stored
// description ({ name, components, enchants, ... }). roles: which chest roles count.
// name may be a custom key: rows of every base it may have, only those that are it.
function indexRows(db, name, { roles = ["storage"] } = {}) {
  const ci = require("../custom-items");
  if (ci.isKey(name)) return ci.basesOf(name).flatMap(b => indexRows(db, b, { roles })).filter(r => ci.matchesDesc(r.item, name));
  const has = t => { try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t); } catch { return false; } };
  if (!has("chest_contents") || !has("chests")) return [];
  try {
    return db.prepare(`SELECT cc.slot, cc.count, cc.item_json, c.id, c.x, c.y, c.z, c.name, c.detected_name, c.role FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id WHERE cc.item_name=? AND c.enabled=1`).all(String(name))
      .filter(r => roles.includes(r.role))
      .map(r => { let d = {}; try { d = JSON.parse(r.item_json) || {}; } catch {} return { chest: { id: r.id, x: r.x, y: r.y, z: r.z, name: r.name, detected_name: r.detected_name }, slot: r.slot, count: r.count, item: { ...d, name: d.name || name, components: Array.isArray(d.components) ? d.components : [] } }; });
  } catch { return []; }
}
// The storage bot's Drop-Off chest name (Drop inventory's setting), "dumpchest" by default.
const dumpChestName = db => setting(db, "inventory_drop_config")?.dumpChestName || "dumpchest";
module.exports = { useChest, targets, withNamedChest, depositNamed, takeFromSupply, takeFromNetwork, putIntoNetwork, namedSpots, dumpChestName, indexRows, CONTAINERS, fmt };
