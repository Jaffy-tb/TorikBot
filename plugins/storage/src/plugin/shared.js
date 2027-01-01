// Storage API shared with other plugins (smelting, crafting) through
// globalThis.TorikBotShared.storage. Other plugins look it up when they use it, so
// load order doesn't matter.
//
// The storage index is kept exact: every chest the storage bot takes items from (or
// puts items into) is re-read from the open window and its index rows are rewritten
// before the window closes, so the Item Storage page never shows items that left.
//
// withdraw / depositToDropoff / returnInventory run on the STORAGE bot only (the
// verified click code checks that the bot doing the work is the storage bot), so call
// them from a task on the core queue. A different bot gets items with deliver(): the
// storage bot carries them to a Bring-To chest.
const holds=require('../storage/holds');
const conn = require('../host/connection');
const db = require('../host/database');
const tasks = require('../host/tasks');
const cancel = require('../host/cancellation');
const { log } = require('../host/logger');
const settings = require('../config/settings');
const registry = require('../storage/chest-registry');
const shut = require('../storage/shut-chests');
const { describeItem, plainDesc } = require('../storage/item-identity');

const label = c => c.detected_name || c.name;
const hold = () => holds.get();
const T = () => require('../storage/transfer');

// Plain items only unless a plugin asks otherwise (item-identity.plainDesc: no name, lore,
// enchants or extra components; the server's custom items run actions when used).
function plainItem(item, registry) { try { return plainDesc(describeItem(item, registry)); } catch { return false; } }

// Storage chests the bot may take from (enabled, above the minimum Y, kind not turned off, scanned).
function storageChests() { return registry.list().filter(c => c.enabled && c.role === 'storage' && !c.kindDisabled && c.last_scanned_at); }

// Index rows of an item in Storage chests: [{chest, slot, count, fingerprint, plain}].
// chestIds: only those chests (any role but ignore), instead of every Storage chest.
function pickedChests(chestIds) {
  const ids = new Set([].concat(chestIds).map(Number));
  return registry.list().filter(c => ids.has(c.id) && c.enabled && c.role !== 'ignore');
}
// name may also be a custom item's key ("projecte:red_matter", core rc.51+ customItems): then
// every base it may have is looked up (paper, slime_ball; core rc.52 basesOf) and
// only stacks of that item count, whatever extra data they carry (plain doesn't apply).
const customItems = () => globalThis.TorikBotLib?.customItems || null;
function sources(name, { plain = true, chestIds = null } = {}) {
  const chests = new Map((chestIds ? pickedChests(chestIds) : storageChests()).map(c => [c.id, c]));
  if (!chests.size) return [];
  const ci = customItems(), key = ci?.isKey(name) ? String(name) : null;
  if (!key && /^[a-z0-9_]+:/.test(String(name))) return [];   // a key this core doesn't know
  const bases = key ? (ci.basesOf ? ci.basesOf(key) : [ci.baseOf(key)]) : [String(name)];
  return bases.flatMap(b => db.prepare('SELECT chest_id,slot,count,fingerprint,item_json FROM chest_contents WHERE item_name=?').all(b))
    .filter(r => chests.has(r.chest_id))
    .map(r => { let d = null; try { d = JSON.parse(r.item_json); } catch {} return { chest: chests.get(r.chest_id), slot: r.slot, count: r.count, fingerprint: r.fingerprint, plain: plainDesc(d), key: key && ci.matchesDesc(d, key), desc: d }; })
    .filter(r => key ? r.key : (!plain || r.plain));
}
function reserved(fingerprint) { try { return require('../requests/reservations').reservedDeliveryQuantity(fingerprint); } catch { return 0; } }
// Items of that name inside compacted shulker boxes in Storage chests (storage 1.22.0):
// [{chest, slot, count, fingerprint, boxFingerprint, plain, key}]. Same name/key/plain rules as sources().
function boxedSources(name, { plain = true, chestIds = null } = {}) {
  const chests = new Map((chestIds ? pickedChests(chestIds) : storageChests()).map(c => [c.id, c]));
  if (!chests.size) return [];
  const ci = customItems(), key = ci?.isKey(name) ? String(name) : null;
  if (!key && /^[a-z0-9_]+:/.test(String(name))) return [];
  const bases = key ? (ci.basesOf ? ci.basesOf(key) : [ci.baseOf(key)]) : [String(name)];
  return bases.flatMap(b => db.prepare('SELECT chest_id,slot,count,fingerprint,box_fingerprint,item_json FROM shulker_contents WHERE item_name=?').all(b))
    .filter(r => chests.has(r.chest_id))
    .map(r => { let d = null; try { d = JSON.parse(r.item_json); } catch {} return { chest: chests.get(r.chest_id), slot: r.slot, count: r.count, fingerprint: r.fingerprint, boxFingerprint: r.box_fingerprint, plain: plainDesc(d), key: key && ci.matchesDesc(d, key), desc: d }; })
    .filter(r => key ? r.key : (!plain || r.plain));
}
// Count in Storage chests (loose and in compacted shulker boxes), minus what queued
// deliveries already promised. withdraw() unpacks a box when the loose items run short.
function stock(name, opts = {}) {
  const rows = [...sources(name, opts), ...boxedSources(name, opts)], byFp = new Map();
  for (const r of rows) byFp.set(r.fingerprint, (byFp.get(r.fingerprint) || 0) + r.count);
  let n = 0; for (const [f, c] of byFp) n += Math.max(0, c - reserved(f));
  return n;
}
// Everything of that item the system holds: Storage and Drop-Off chests, any variant,
// including what compacted shulker boxes hold.
function totals(name) {
  const ci = customItems(), key = ci?.isKey(name) ? String(name) : null;
  const bases = key ? (ci.basesOf ? ci.basesOf(key) : [ci.baseOf(key)]) : [String(name)];
  let n = 0;
  for (const table of ['chest_contents', 'shulker_contents']) for (const b of bases) {
    const rows = db.prepare(`SELECT t.count, t.item_json FROM ${table} t JOIN chests c ON c.id=t.chest_id
      WHERE t.item_name=? AND c.role IN ('storage','dropoff') AND c.enabled=1 AND c.y>=? AND c.last_scanned_at IS NOT NULL`).all(b, settings.storageMinY);
    for (const r of rows) { let d = null; if (key) try { d = JSON.parse(r.item_json); } catch {} if (!key || ci.matchesDesc(d, key)) n += r.count; }
  }
  return n;
}
function bringToChests() {
  return registry.list().filter(c => c.enabled && ['bringto', 'destination'].includes(c.role)).map(c => ({ id: c.id, name: label(c), x: c.x, y: c.y, z: c.z }));
}
// The Drop-Off chest to put things in: the one named `name` (default "dumpchest") if
// there is one, else the nearest Drop-Off chest.
function dropoffChest(bot, name = 'dumpchest', { skip = null } = {}) {
  const drops = registry.list().filter(c => c.enabled && c.role === 'dropoff');
  const p = bot?.entity?.position;
  const dist = c => p ? Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z) : 0;
  const want = String(name || '').trim().toLowerCase();
  const named = want ? drops.filter(c => String(c.detected_name || '').trim().toLowerCase() === want || String(c.name || '').trim().toLowerCase() === want) : [];
  // 1.29.16: one that didn't open a moment ago comes last, also when it is the named one. `skip`: ids
  // the caller has been to; then there may be none left.
  const left = l => l.filter(c => !skip?.has(c.id)), open = l => left(l).filter(c => !shut.resting(c)), near = l => l.sort((a, b) => dist(a) - dist(b))[0];
  return near(open(named)) || near(open(drops)) || near(left(named)) || near(left(drops)) || null;
}
// Another plugin's bot couldn't open this chest (or could): the others go to another one for a few minutes.
function didntOpen(chest, why) { const c = registry.list().find(c => c.id === chest?.id) || chest; if (!shut.resting(c)) log('warn', `${label(c)} didn't open, so other chests go first for ${shut.REST_MS / 60000} minutes`, { chestId: c.id, error: String(why || '') }); shut.note(c, why); }
const opened = chest => shut.fine(chest);

function ensureStorageBot(bot) {
  if (!bot?.entity) throw Error('The storage bot is not in the world');
  if (conn.getBot() !== bot) throw Error('Only the storage bot can do this (the storage plugin checks every click against the storage bot)');
  if (hold()) throw Error('A storage transfer is unresolved; recover it on the Task Queue page first');
}
function freeRoom(bot, w, item) {
  const t = T();
  const slots = require('../bot/safe-hand').pickupSlots(bot, w);
  const f = t.fp(item);
  return { slots: t.compatibleTargets(w, slots, f, item), room: t.capacity(w, slots, f, item) };
}

// Take `count` items that match(item) out of chests into the storage bot's inventory.
// chestsFor() -> the chests to try (re-read after every chest). Exact amounts (whole stacks
// by shift-click, the rest with verified cursor clicks). Each chest's index rows are rewritten
// from the live window before it closes. Returns { taken, chests: [{id, name, taken}], short }.
async function take(bot, match, count, { what = 'items', chestsFor, report = () => {}, maxChests = 40 } = {}) {
  ensureStorageBot(bot);
  count = Math.floor(Number(count));
  if (!Number.isSafeInteger(count) || count < 1) throw Error('Invalid amount to take');
  const t = T();
  let taken = 0; const visited = []; const skip = new Set();
  for (let visits = 0; taken < count && visits < maxChests; visits++) {
    cancel.check();
    const candidates = chestsFor().filter(c => !skip.has(c.id));
    if (!candidates.length) break;
    const p = bot.entity.position;
    const chest = candidates.sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y, a.z - p.z) - Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z))[0];
    skip.add(chest.id);
    let got = 0, full = false, opened = false;
    report({ stage: `taking ${what} from ${label(chest)}`, done: taken, total: count });
    try {
      await cancel.critical(() => t.withWindow(bot, chest, async w => {
        opened = true;
        try {
          for (let s = 0; s < w.inventoryStart && taken + got < count; s++) {
            cancel.check();
            const item = w.slots[s];
            if (!item || !match(item)) continue;
            const need = count - taken - got;
            const { slots, room } = freeRoom(bot, w, item);
            if (room <= 0) { full = true; break; }
            const n = Math.min(need, item.count, room);
            try {
              if (n === item.count && room >= item.count) got += await t.shiftPickup(bot, w, s);
              else { await t.moveSlots(bot, w, s, slots, n, t.fp(item)); got += n; }
            } catch (e) {
              if (e instanceof cancel.CancelledError) throw e;
              if (['DUMP_REPLAN', 'NO_CLICK', 'REPLAN'].includes(e.code) && !w.selectedItem && bot.currentWindow === w) { log('warn', `Taking ${what} from ${label(chest)}: ${e.message}`); continue; }
              throw e;
            }
          }
        } finally {
          // Keep the index exact: the window is the truth about this chest right now.
          if (bot.currentWindow === w) { try { t.snapshot(chest, w, { allowRoleChange: true }); } catch (e) { log('warn', `Could not update the index for ${label(chest)}`, { error: e.message }); } }
        }
      }));
    } catch (e) {
      if (e instanceof cancel.CancelledError) throw e;
      if (opened && (bot.currentWindow || bot.inventory?.selectedItem)) throw e;
      if (conn.getBot() !== bot) throw e;
      log('warn', `Could not take ${what} from ${label(chest)} (#${chest.id})`, { error: e.message });
    }
    taken += got;
    if (got) visited.push({ id: chest.id, name: label(chest), taken: got });
    if (full) break;
  }
  return { taken, chests: visited, short: count - taken };
}
// Take `count` of an item (a name, or a custom item key) out of Storage chests into the
// storage bot's inventory, plain items only unless plain:false. When the loose items run
// short, compacted shulker boxes holding the item are unpacked first (their contents go
// back into Storage loose, the owner's rule).
// chestIds (optional): take only from those chests (any role but ignore). They are opened
// even when the index has nothing for them, since the open chest is what counts.
async function withdraw(bot, name, count, { plain = true, report = () => {}, maxChests = 40, chestIds = null } = {}) {
  ensureStorageBot(bot);
  count = Math.floor(Number(count));
  if (!Number.isSafeInteger(count) || count < 1) throw Error('Invalid amount to take');
  const ci = customItems(), key = ci?.isKey(name) ? String(name) : null;
  const match = item => key ? ci.matches(item, key) && !require('../storage/shulker-boxes').isShulker(item) : item.name === name && (!plain || plainItem(item, bot.registry));
  if (!chestIds) {
    const loose = sources(name, { plain }).reduce((n, r) => n + r.count, 0);
    if (loose < count && boxedSources(name, { plain }).length) {
      try { await require('../automation/compact').unpackFor(bot, { boxes: () => boxedSources(name, { plain }).map(r => ({ chest_id: r.chest.id, slot: r.slot, box_fingerprint: r.boxFingerprint, count: r.count })), need: count - loose, report, keepOthers: true }); }
      catch (e) { if (e instanceof cancel.CancelledError || bot.currentWindow || bot.inventory?.selectedItem || hold()) throw e; log('warn', `Could not unpack a shulker box of ${name}`, { error: e.message }); }
    }
  }
  const chestsFor = () => {
    const byChest = new Map(); for (const r of sources(name, { plain, chestIds })) byChest.set(r.chest.id, r.chest);
    if (chestIds) for (const c of pickedChests(chestIds)) byChest.set(c.id, c);
    return [...byChest.values()];
  };
  const r = await take(bot, match, count, { what: name, chestsFor, report, maxChests });
  if (r.taken) log('info', `Took ${r.taken} ${name} out of storage for another plugin`, { chests: r.chests.map(c => `#${c.id} ${c.taken}`).join(', ') });
  return r;
}

// Put items from the storage bot's inventory into the Drop-Off chest (the named
// "dumpchest" first). keep(item, slot) -> true leaves that stack with the bot; the hand
// food always stays. The chest's index rows are rewritten before it closes, so the
// items show as "pending" until the storage bot sorts them.
// Returns { stored, left, chest } (left = items it couldn't put in).
async function depositToDropoff(bot, { keep = () => false, chestName = 'dumpchest', report = () => {} } = {}) {
  ensureStorageBot(bot);
  const t = T();
  const chest = dropoffChest(bot, chestName);
  if (!chest) throw Error('No Drop-Off chest is set up (Chest Manager → role Drop-Off)');
  const food = require('../automation/food').getSettings();
  const q = bot.quickBarSlot;
  const handSlot = Number.isInteger(q) ? 36 + q : -1;
  const cargo = () => {
    const out = new Map();
    for (const i of bot.inventory.items()) {
      if (i.slot < 9 || i.slot >= 45) continue;
      if (i.slot === handSlot && require('../bot/safe-hand').plainFood(bot, i, food)) continue;
      if (keep(i, i.slot)) continue;
      const f = t.fp(i); out.set(f, (out.get(f) || 0) + i.count);
    }
    return out;
  };
  const before = cargo(); const total = [...before.values()].reduce((a, b) => a + b, 0);
  if (!total) return { stored: 0, left: 0, chest: label(chest) };
  let stored = 0;
  report({ stage: `putting ${total} items into ${label(chest)}`, done: 0, total });
  await cancel.critical(() => t.withWindow(bot, chest, async w => {
    try {
      for (const [f, n] of before) {
        cancel.check();
        const have = t.playerCount(w, f);
        if (!have) continue;
        const amount = Math.min(n, have);
        const moved = await t.depositCargo(bot, w, f, amount, have - amount, true, true);
        stored += moved;
        report({ stage: `putting items into ${label(chest)}`, done: stored, total });
      }
    } finally {
      if (bot.currentWindow === w) { try { t.snapshot(chest, w, { allowRoleChange: true }); } catch (e) { log('warn', `Could not update the index for ${label(chest)}`, { error: e.message }); } }
    }
  }));
  return { stored, left: Math.max(0, total - stored), chest: label(chest) };
}

// Put everything the storage bot carries back into Storage chests (its normal self-sort).
async function returnInventory(bot, report = () => {}) {
  ensureStorageBot(bot);
  return require('../automation/self-sort').sortOwnInventory(bot, report);
}

// For another bot: queue 'deliver' tasks (one per item variant, biggest stacks first)
// that make the storage bot carry `count` of an item to a Bring-To chest. The index
// drops as each chest is emptied (transfer() re-reads every chest it opens), and queued
// deliveries reserve their stock so nothing is promised twice.
function deliver(name, count, { plain = true, toChestId, requester = 'plugin' } = {}) {
  count = Math.floor(Number(count));
  if (!Number.isSafeInteger(count) || count < 1) throw Error('Invalid amount to deliver');
  const dests = bringToChests();
  const dest = toChestId != null ? dests.find(c => c.id === Number(toChestId)) : dests[0];
  if (!dest) throw Error(toChestId != null ? `Chest #${toChestId} is not an enabled Bring-To chest` : 'No Bring-To chest is set up (Chest Manager → role Bring-To)');
  const byFp = new Map();
  // Items packed in shulker boxes count: the deliver task unpacks a box when it needs to.
  for (const r of [...sources(name, { plain }), ...boxedSources(name, { plain })]) byFp.set(r.fingerprint, (byFp.get(r.fingerprint) || 0) + r.count);
  const variants = [...byFp].map(([f, n]) => [f, Math.max(0, n - reserved(f))]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const available = variants.reduce((a, [, n]) => a + n, 0);
  if (available < count) throw Error(`Not enough ${name} in storage: ${available} available${plain ? ' (plain items only)' : ''}, ${count} needed`);
  const ids = []; let left = count;
  for (const [f, n] of variants) {
    if (!left) break;
    const take = Math.min(n, left);
    ids.push(tasks.enqueue('deliver', { fingerprint: f, quantity: take, destinationChestId: dest.id, requester }).id);
    left -= take;
  }
  log('info', `${requester}: queued delivery of ${count} ${name} to ${dest.name}`, { tasks: ids });
  const wait = () => new Promise(resolve => {
    const done = new Map();
    const check = () => {
      for (const id of ids) {
        if (done.has(id)) continue;
        const row = db.prepare('SELECT status,error,result FROM tasks WHERE id=?').get(id);
        if (!row) { done.set(id, { status: 'failed', error: 'Task disappeared' }); continue; }
        if (['completed', 'failed', 'cancelled'].includes(row.status)) done.set(id, row);
      }
      if (done.size < ids.length) return;
      tasks.events?.removeListener?.('changed', check); clearInterval(timer);
      let delivered = 0; const failed = [];
      for (const [id, row] of done) {
        let res = null; try { res = JSON.parse(row.result || 'null'); } catch {}
        if (row.status === 'completed') delivered += Number(res?.deposited) || 0;
        else { failed.push({ taskId: id, error: row.error || row.status }); const m = /Confirmed delivered (\d+)\//.exec(row.error || ''); if (m) delivered += Number(m[1]); }
      }
      resolve({ delivered, failed });
    };
    tasks.events?.on?.('changed', check);
    const timer = setInterval(check, 5000);
    check();
  });
  return { ok: true, tasks: ids, destination: dest, wait };
}

// For a bot that is NOT the storage bot and takes items from chests itself: items packed in
// shulker boxes can't be taken that way. unpack() queues a storage-bot task that unpacks
// boxes until `count` of the item lie loose in Storage (the box contents stay loose).
// Returns { ok, task, wait } (wait() resolves when the task ends), or { ok: true, task: null }
// when enough is loose already or nothing is packed.
// 1.26.4: boxes (["chestId:slot", ...]) unpacks just those boxes, however much lies loose
// (the anvil asks for the boxes holding the books it can use, e.g. 81 Sharpness IV).
function unpack(name, count, { plain = true, requester = 'plugin', boxes = null } = {}) {
  count = Math.floor(Number(count));
  if (!Number.isSafeInteger(count) || count < 1) throw Error('Invalid amount to unpack');
  const loose = sources(name, { plain }).reduce((n, r) => n + r.count, 0);
  const pick = Array.isArray(boxes) && boxes.length ? [...new Set(boxes.map(String))].sort() : null;
  const none = { ok: true, task: null, wait: async () => ({ status: 'completed' }) };
  if (pick ? !boxedSources(name, { plain }).some(r => pick.includes(`${r.chest.id}:${r.slot}`)) : (loose >= count || !boxedSources(name, { plain }).length)) return none;
  const existing = tasks.active('unpack_items').find(t => { try { const p = JSON.parse(t.payload); return p.name === name && p.plain === plain && (pick ? JSON.stringify(p.boxes || null) === JSON.stringify(pick) : !p.boxes && p.count >= count); } catch { return false; } });
  const id = existing ? existing.id : tasks.enqueue('unpack_items', pick ? { name, count, plain, requester, boxes: pick } : { name, count, plain, requester }).id;
  const wait = () => new Promise(resolve => {
    const check = () => { const row = db.prepare('SELECT status,error FROM tasks WHERE id=?').get(id); if (!row || ['completed', 'failed', 'cancelled'].includes(row.status)) { clearInterval(timer); tasks.events?.removeListener?.('changed', check); resolve(row || { status: 'failed', error: 'Task disappeared' }); } };
    const timer = setInterval(check, 3000); tasks.events?.on?.('changed', check); check();
  });
  log('info', `${requester}: queued unpacking shulker boxes of ${name} (needs ${count}, ${loose} loose)`, { task: id });
  return { ok: true, task: id, wait };
}
// The unpack_items task (storage bot).
async function unpackTask({ name, count, plain = true, boxes: only = null }, task, report = () => {}) {
  const bot = conn.getBot(); ensureStorageBot(bot);
  const loose = () => sources(name, { plain }).reduce((n, r) => n + r.count, 0);
  const want = Array.isArray(only) && only.length ? new Set(only.map(String)) : null;
  if (!want && loose() >= count) return { message: `${loose()} ${name} already loose` };
  const boxes = () => boxedSources(name, { plain }).reduce((m, r) => { const k = `${r.chest.id}:${r.slot}`; if (want && !want.has(k)) return m; if (!m.has(k)) m.set(k, { chest_id: r.chest.id, slot: r.slot, box_fingerprint: r.boxFingerprint, count: 0 }); m.get(k).count += r.count; return m; }, new Map());
  const need = want ? [...boxes().values()].reduce((n, b) => n + b.count, 0) : count - loose();
  const r = await require('../automation/compact').unpackFor(bot, { boxes: () => [...boxes().values()], need, report });
  return { message: `Unpacked ${r.boxes} shulker box(es) of ${name}; ${loose()} loose now` };
}

// For a bot that is NOT the storage bot (crafting's "whole storage network" mode): it opens a
// registered chest itself, takes items, and hands over what the chest holds now (the items
// in its open window, before closing). The chest's index rows are rewritten from that, so the
// counts are right straight away. Returns { chest, removed: {name: n}, added: {name: n} }.
// A chest named in an unresolved storage transfer is only marked for a rescan.
function reportContents(chestId, items, { by = 'plugin', registry: reg = null } = {}) {
  if (!Array.isArray(items)) throw Error('items must be the open window\'s container items');
  // One transaction.
  return recordChest(chestId, by, chest => require('../storage/inventory-index').replaceChestContents(chest.id, items.filter(inChest)));
}
const inChest = i => i && i.name && i.count > 0 && Number.isInteger(i.slot) && i.slot >= 0 && i.slot < 54;
// The same from finished index rows instead of a window (1.28.0).
function reportRows(chestId, rows, boxes = [], { by = 'plugin' } = {}) {
  return recordChest(chestId, by, chest => require('../storage/inventory-index').writeRows(chest.id, rows, boxes));
}
function recordChest(chestId, by, write) {
  const chest = registry.list().find(c => c.id === Number(chestId));
  if (!chest) throw Error(`Chest #${chestId} is not registered`);
  // 1.27.0: remembered for sorting recovery, also when the chest is in an unfinished transfer.
  require('../storage/others').note(chest.id, by);
  // Any storage bot's unresolved transfer (1.24.0: each bot has its own journal).
  for (const h of holds.all()) {
    let j = {}; try { j = JSON.parse(h.value); } catch {}
    if (![j.source, j.destination, ...(j.affected || [])].includes(chest.id)) continue;
    // 1.29.12: a transfer that simply goes on right now. What the other bot saw in the chest is right then, unless
    // items are on their way in or out of this very chest. A chest marked for a rescan counts as empty for everybody
    // until a storage bot has looked: a base's builders bought what was in there (2026-12-30).
    const clicking = [j.destination, ...(j.operation === 'pickup' ? [j.source] : [])];
    if (j.phase === 'verified' || (j.phase === 'pending' && j.operation && !clicking.includes(chest.id))) continue;
    T().invalidate(chest); log(j.phase === 'pending' ? 'info' : 'warn', j.phase === 'pending' ? `${by}: ${label(chest)} was in use by a storage bot at the same moment; it is looked at again` : `${by}: ${label(chest)} is part of an unresolved transfer; marked for a rescan instead`); return { chest: chest.id, removed: {}, added: {}, rescan: true };
  }
  const counts = () => { const m = new Map(); for (const r of db.prepare('SELECT item_name,count FROM chest_contents WHERE chest_id=?').all(chest.id)) m.set(r.item_name, (m.get(r.item_name) || 0) + r.count); return m; };
  const before = counts();
  write(chest);
  registry.updateScan(chest.id);
  const after = counts();
  const removed = {}, added = {};
  for (const n of new Set([...before.keys(), ...after.keys()])) { const d = (after.get(n) || 0) - (before.get(n) || 0); if (d < 0) removed[n] = -d; else if (d > 0) added[n] = d; }
  const text = o => Object.entries(o).map(([n, c]) => `${c} ${n}`).join(', ');
  if (Object.keys(removed).length || Object.keys(added).length) log('info', `${by} took from ${label(chest)} (#${chest.id}): ${text(removed) || 'nothing'}${Object.keys(added).length ? `; index also found ${text(added)} more than it had` : ''}`);
  return { chest: chest.id, removed, added };
}

// Click helpers for plugins that open other windows (furnaces) with the storage bot.
// All of them verify against the server, like storage's own clicks.
function clicks() {
  const t = T();
  return { fp: t.fp, shiftPickup: t.shiftPickup, moveSlots: t.moveSlots, playerSlots: t.playerSlots, playerCount: t.playerCount,
    assertWindow: t.assertWindow, canCloseWindow: t.canCloseWindow, closeWindow: t.closeWindow, compatibleTargets: t.compatibleTargets, capacity: t.capacity,
    depositCargo: t.depositCargo, stackSize: (item, reg) => require('../storage/stack-size').stackSize(item, reg) };
}
// Before opening any container: the hunger check and plain food in the hand (the owner's rule).
async function prepare(bot) { ensureStorageBot(bot); await require('../automation/food').checkpoint(bot); }
async function selectSafeHand(bot) { return require('../bot/safe-hand').select(bot); }
function hasCargo(bot) { try { return require('../automation/self-sort').hasCargo(bot); } catch { return false; } }

const api = { version: 3, customKeys: !!customItems(), reportContents, reportRows, writeRows: (...a) => require('../storage/inventory-index').writeRows(...a), indexChanged: () => require('../storage/inventory-index').changed(), plainItem, stock, totals, sources, boxedSources, take, unpack, unpackTask, bringToChests, dropoffChest, didntOpen, opened, withdraw, depositToDropoff, returnInventory, deliver,
  clicks, prepare, selectSafeHand, hasCargo, hasHold: () => !!hold(), storageBot: () => conn.getBot() };

function install() {
  const shared = require('../host/bridge').shared();
  shared.storage = api;
  return api;
}
module.exports = { install, inChest, ...api };
