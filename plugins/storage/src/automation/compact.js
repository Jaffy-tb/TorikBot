// Trash and shulker compacting for the storage bot (storage 1.22.0, the owner 2026-12-15).
//
// TRASH: rules pick items (every plain item of a name, one item group such as diamond
// chestplates named "bone", or one exact item) and how many to keep. Anything over the limit
// goes into the Trash chest (a chest named "Trash", or one picked on the page) or into the
// server's /trash window. Only the items of the rule are ever clicked; the bot's hand food
// never moves.
//
// COMPACTING: when one kind of item lies loose in Storage as 30 stacks or more, the bot packs
// 27 stacks into an empty shulker box from storage and keeps the rest loose (at least 3), so
// they stay quick to take. One box only ever holds one kind of item (shulker-boxes.groupKey).
// Packed boxes are indexed (shulker_contents): Item Storage shows what is inside, other plugins
// count it as stock, and a request that needs more than the loose items unpacks a box: all of
// it goes back into Storage loose, and that item isn't packed again until it reaches 30 stacks
// again. A request for 27 stacks or more is delivered in the packed boxes as they are.
//
// Settings keys: storage_trash, storage_compact, storage_compact_hold (groups unpacked while
// they still had 30+ stacks loose: not packed again until they fall under 30 or grow a box).
const db = require('../host/database');
const cancel = require('../host/cancellation');
const { log } = require('../host/logger');
const registry = require('../storage/chest-registry');
const SB = require('../storage/shulker-boxes');
const { describeItem, plainDesc } = require('../storage/item-identity');
const settings = require('../config/settings');

const THRESHOLD = 30, BOX = 27, KEEP = 3, MAX_BOXES_PER_RUN = 6, MAX_TRASH_TRIPS = 25;
const label = c => c.detected_name || c.name;
const S = () => require('../plugin/shared');
const T = () => require('../storage/transfer');
const U = () => require('./shulker-unpack');
const wait = ms => new Promise(r => setTimeout(r, ms));
function getJson(k, d) { try { const v = db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value; return v ? { ...d, ...JSON.parse(v) } : { ...d }; } catch { return { ...d }; } }
function setJson(k, v) { db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(k, JSON.stringify(v)); }

// ---- settings ----
const TRASH_DEFAULT = { enabled: false, method: 'chest', command: '/trash', sellCommand: '/sell hand', chestId: null, rules: [] };
const COMPACT_DEFAULT = { enabled: false, exclude: [], spot: null, keepEmpty: 1 };   // keepEmpty: empty boxes left for kits
const MATCHES = ['plain', 'group', 'exact'];
function trashConfig() { const c = getJson('storage_trash', TRASH_DEFAULT); c.rules = Array.isArray(c.rules) ? c.rules : []; return c; }
function compactConfig() { const c = getJson('storage_compact', COMPACT_DEFAULT); c.exclude = Array.isArray(c.exclude) ? c.exclude : []; return c; }
function setTrashConfig(body = {}) {
  const c = trashConfig();
  if ('enabled' in body) c.enabled = body.enabled === true;
  if ('method' in body) { if (!['chest', 'command'].includes(body.method)) throw Error('Trash method must be chest or command'); c.method = body.method; }
  if ('command' in body) { const cmd = String(body.command || '').trim(); if (!/^\/\S/.test(cmd) || cmd.length > 60) throw Error('The trash command must start with / (for example /trash)'); c.command = cmd; }
  if ('sellCommand' in body) { const cmd = String(body.sellCommand || '').trim(); if (!/^\/\S/.test(cmd) || cmd.length > 60) throw Error('The sell command must start with / (for example /sell hand)'); c.sellCommand = cmd; }
  if ('chestId' in body) c.chestId = body.chestId == null || body.chestId === '' ? null : Number(body.chestId);
  if ('rules' in body) {
    if (!Array.isArray(body.rules)) throw Error('rules must be a list');
    c.rules = body.rules.map((r, i) => {
      const match = MATCHES.includes(r.match) ? r.match : 'plain';
      const keep = Math.floor(Number(r.keep));
      if (!Number.isSafeInteger(keep) || keep < 0) throw Error(`Rule ${i + 1}: keep must be 0 or more`);
      if (match === 'plain' && !r.name) throw Error(`Rule ${i + 1}: pick an item`);
      if (match === 'group' && !r.group) throw Error(`Rule ${i + 1}: pick an item`);
      if (match === 'exact' && !r.fingerprint) throw Error(`Rule ${i + 1}: pick an item`);
      // 1.28.4: sell instead of trash. Never for named, enchanted or exact items.
      if (r.sell === true && match !== 'plain') throw Error(`Rule ${i + 1}: only plain items can be sold`);
      return { ...(r.sell === true ? { sell: true } : {}), id: String(r.id || `${Date.now().toString(36)}${i}`), match, name: String(r.name || ''), group: r.group ? String(r.group) : null, fingerprint: r.fingerprint ? String(r.fingerprint) : null, label: String(r.label || r.name || '').slice(0, 80), keep };
    });
  }
  setJson('storage_trash', c); return c;
}
function setCompactConfig(body = {}) {
  const c = compactConfig();
  if ('enabled' in body) c.enabled = body.enabled === true;
  if ('exclude' in body) { if (!Array.isArray(body.exclude)) throw Error('exclude must be a list'); c.exclude = body.exclude.map(x => ({ key: String(x.key || ''), label: String(x.label || x.key || '').slice(0, 80) })).filter(x => x.key); }
  if ('keepEmpty' in body) { const n = Math.floor(Number(body.keepEmpty)); if (!Number.isSafeInteger(n) || n < 0 || n > 500) throw Error('Empty boxes to keep must be 0 or more'); c.keepEmpty = n; }
  if ('spot' in body) {
    const p = body.spot;
    if (p == null || p === '') c.spot = null;
    else { const v = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) }; if (![v.x, v.y, v.z].every(Number.isSafeInteger)) throw Error('The work spot needs whole x, y and z'); c.spot = v; }
  }
  setJson('storage_compact', c); return c;
}

// ---- what lies where ----
const storageChests = () => registry.list().filter(c => c.enabled && c.role === 'storage' && !c.kindDisabled && c.last_scanned_at);
// Rows come from the parsed index snapshot (1.24.1): no database read or JSON parse unless the
// index changed. r.d is shared between rows: never change it.
const IX = () => require('../storage/inventory-index');
// Loose index rows in Storage chests (not compacted boxes), described: [{chest, slot, count, d}].
// only: { name } (that item id) or { shulker: true } (shulker boxes only).
function looseRows(only = {}) {
  const chests = new Map(storageChests().map(c => [c.id, c]));
  const out = [];
  for (const r of IX().snapshot().loose) {
    const chest = chests.get(r.chest_id); if (!chest || !r.d) continue;
    if (only.name && r.name !== only.name) continue;
    if (only.shulker && !/shulker_box$/.test(r.name || '')) continue;
    out.push({ chest, slot: r.slot, count: r.count, d: r.d });
  }
  return out;
}
// Items inside compacted boxes in Storage chests: [{chest, slot, count, d, boxFingerprint, groupKey}].
function boxedRows() {
  const chests = new Map(storageChests().map(c => [c.id, c]));
  const out = [];
  for (const r of IX().snapshot().boxed) { const chest = chests.get(r.chest_id); if (chest && r.d) out.push({ chest, slot: r.slot, count: r.count, d: r.d, boxFingerprint: r.boxFingerprint, groupKey: r.groupKey }); }
  return out;
}
// groupKey / plainDesc of a shared parsed item, worked out once.
const memo = fn => { const m = new WeakMap(); return d => { if (!d || typeof d !== 'object') return fn(d); if (!m.has(d)) m.set(d, fn(d)); return m.get(d); }; };
const groupKeyOf = memo(d => SB.groupKey(d)), plainOf = memo(d => plainDesc(d));
const stackOf = d => Math.max(1, d?.stackSize ?? 64);
// Loose items by group: key -> {key, label, name, stackSize, items, stacks, sample}.
function looseGroups(rows = looseRows()) {
  const out = new Map();
  for (const r of rows) {
    if (SB.isShulker(r.d)) continue;
    const key = groupKeyOf(r.d); if (!key) continue;
    const g = out.get(key) || out.set(key, { key, name: r.d.name, stackSize: stackOf(r.d), items: 0, stacks: 0, sample: r.d }).get(key);
    g.items += r.count;
  }
  for (const g of out.values()) { g.stacks = g.stackSize > 1 ? g.items / g.stackSize : g.items; g.label = SB.groupLabel(g.key, g.sample); }
  return out;
}
// Empty shulker boxes in Storage chests: [{chest, slot, count, d}].
const emptyBoxRows = () => looseRows({ shulker: true }).filter(r => SB.empty(r.d) && plainOf(r.d));

// Filled shulker boxes with mixed items lying in Storage (from before 1.23.3): [{chest, slot, count, d}].
const mixedBoxRows = () => looseRows({ shulker: true }).filter(r => SB.filled(r.d));
// The owner (2026-12-16): only single-item boxes belong in Storage. With Drop-Off unpacking on, mixed
// boxes are carried to the Drop-Off chest, where the next sort unpacks them.
async function evictMixedBoxes(bot, report = () => {}) {
  if (!U().enabled() || !mixedBoxRows().length) return 0;
  // 1.24.3 (the owner's Drop-Off was full): never carry boxes into a Drop-Off without room for them
  // plus 9 more stacks, nor while unpacking there keeps failing (they would just pile up).
  if (require('./sorting-engine').unpackFailedRecently()) return 0;
  const room = require('../plugin/tasks').dropoffFreeSlots() - 9;
  const cap = Math.min(Math.max(0, freeSlots(bot) - 1), Math.max(0, room)); if (!cap) return 0;
  const chestsFor = () => [...new Map(mixedBoxRows().map(r => [r.chest.id, r.chest])).values()];
  const got = await S().take(bot, i => SB.mixed(i, bot.registry), Math.min(cap, mixedBoxRows().length), { what: 'shulker boxes with mixed items', chestsFor, report, maxChests: 30 });
  if (!got.taken) return 0;
  const r = await S().depositToDropoff(bot, { keep: i => !SB.mixed(i, bot.registry), report });
  log('info', `Moved ${r.stored} shulker box(es) with mixed items from Storage to ${r.chest} to be unpacked`);
  return r.stored;
}

// ---- trash rules ----
function ruleMatches(rule, d) {
  if (!d || SB.isShulker(d)) return false;
  if (rule.match === 'exact') return d.fingerprint === rule.fingerprint;
  if (rule.match === 'group') return groupKeyOf(d) === rule.group;
  return d.name === rule.name && plainOf(d);
}
// 1.26.13 (2026-12-26): planTrash tested every index row against every trash rule: 172 rules x
// 16.7k rows = 2.9 million checks, 0.8 to 1.6 s with the whole of TorikBot waiting, once a minute
// (the longest pauses in the 12-26 22:51-23:00 profiles). The rows are now sorted once by what the
// rules compare (fingerprint, group, name), and each rule reads only its own rows. Same matches
// as ruleMatches(): a test runs both over the same rows.
function trashRowsByRule(rows) {
  const kept = rows.filter(r => r.d && !SB.isShulker(r.d)), by = new Map();
  const bucket = (kind, keyOf) => {
    let m = by.get(kind); if (m) return m;
    m = new Map(); by.set(kind, m);
    for (const r of kept) { const k = keyOf(r.d), a = m.get(k); if (a) a.push(r); else m.set(k, [r]); }
    return m;
  };
  return rule => {
    if (rule.match === 'exact') return bucket('exact', d => d.fingerprint).get(rule.fingerprint) || [];
    if (rule.match === 'group') return bucket('group', d => groupKeyOf(d)).get(rule.group) || [];
    return (bucket('name', d => d.name).get(rule.name) || []).filter(r => plainOf(r.d));
  };
}
// Does any of these rules match the item? Same answer as rules.some(r => ruleMatches(r, d)),
// with one lookup per kind of rule instead of one check per rule.
function anyTrashRule(rules) {
  const exact = new Set(), group = new Set(), name = new Set();
  for (const r of rules) {
    if (r.match === 'exact') exact.add(r.fingerprint);
    else if (r.match === 'group') group.add(r.group);
    else name.add(r.name);
  }
  return d => !!d && !SB.isShulker(d) && (exact.has(d.fingerprint) || (group.size > 0 && group.has(groupKeyOf(d))) || (name.has(d.name) && !!plainOf(d)));
}
function countOf(rows) { let n = 0; for (const r of rows) n += r.count; return n; }
function planTrash(cfg = trashConfig(), loose = looseRows(), boxed = boxedRows()) {
  const inL = trashRowsByRule(loose), inB = trashRowsByRule(boxed);
  return cfg.rules.map(rule => {
    const inLoose = countOf(inL(rule)), inBoxes = countOf(inB(rule)), total = inLoose + inBoxes;
    return { rule, total, inLoose, inBoxes, excess: Math.max(0, total - rule.keep) };
  });
}
// The Trash chest: the one picked on the page, else a registered chest named "Trash" that
// isn't a Storage, Drop-Off or Bring-To chest.
function trashChest(cfg = trashConfig()) {
  const all = registry.list();
  if (cfg.chestId != null) { const c = all.find(x => x.id === cfg.chestId); if (c && !['storage', 'dropoff', 'bringto', 'destination'].includes(c.role)) return c; }
  return all.filter(c => /^trash(\s*(chest|bin|can))?\s*#?\d*$/i.test(String(c.detected_name || c.name || '').trim()) && !['storage', 'dropoff', 'bringto', 'destination'].includes(c.role))[0] || null;
}

// ---- compacting plan ----
const holds = () => getJson('storage_compact_hold', {});
function eligible(g, hold) {
  if (g.stacks < THRESHOLD) return false;
  const h = hold[g.key];
  return h == null || g.stacks >= h + BOX;
}
// Items a crafting rule turns into something else (storage 1.26.0, the owner: "diamonds turned into
// blocks before put into shulker boxes"): the crafting plugin's consumes() -> { name: kept }.
// Those plain items stay loose, so crafting gets them first and the rule's kept amount is loose.
function craftingConsumes() {
  try { const f = require('../host/bridge').shared().crafting?.consumes; const m = typeof f === 'function' ? f() : null; return m && typeof m === 'object' ? m : {}; }
  catch (e) { log('warn', 'Could not ask crafting which items its rules use', { error: e.message }); return {}; }
}
function planCompact({ cfg = compactConfig(), trash = trashConfig(), groups = looseGroups(), hold = holds(), boxes = emptyBoxRows().reduce((n, r) => n + r.count, 0), crafting = craftingConsumes() } = {}) {
  const excluded = new Set(cfg.exclude.map(x => x.key));
  // 1.26.13: one lookup per group instead of every rule per group (same answer).
  const rules = trash.enabled ? trash.rules || [] : [], anyRule = anyTrashRule(rules), plainNames = new Set(rules.filter(r => r.match === 'plain').map(r => r.name));
  const trashed = g => rules.length > 0 && (anyRule(g.sample) || plainNames.has(g.name));
  const crafted = g => Object.prototype.hasOwnProperty.call(crafting, g.name) && plainOf(g.sample);
  const out = [], forCrafting = [];
  for (const g of groups.values()) {
    if (crafted(g) && eligible(g, hold)) { forCrafting.push(g.label); continue; }
    if (excluded.has(g.key) || excluded.has(`name:${g.name}`) || !eligible(g, hold) || trashed(g)) continue;
    out.push({ ...g, boxes: Math.floor((g.stacks - KEEP) / BOX) });
  }
  out.sort((a, b) => b.stacks - a.stacks);
  let left = boxes - Math.max(0, Number(cfg.keepEmpty) || 0); const plan = [];
  for (const g of out) { if (left <= 0) break; const n = Math.min(g.boxes, left); if (n > 0) { plan.push({ ...g, boxes: n }); left -= n; } }
  return { plan, wanted: out, forCrafting, emptyBoxes: boxes, short: out.reduce((n, g) => n + g.boxes, 0) - plan.reduce((n, g) => n + g.boxes, 0) };
}
// After a box was unpacked: remember groups that still have 30+ stacks loose, forget the others.
function refreshHolds(keys = null) {
  const h = holds(), groups = looseGroups();
  for (const k of Object.keys(h)) { const g = groups.get(k); if (!g || g.stacks < THRESHOLD) delete h[k]; }
  for (const k of keys || []) { const g = groups.get(k); if (g && g.stacks >= THRESHOLD) h[k] = g.stacks; }
  setJson('storage_compact_hold', h);
}

// ---- bot work ----
const fp = i => T().fp(i);
const handSlotOf = (bot, w) => (w.inventoryEnd - w.inventoryStart === 36 && Number.isInteger(bot.quickBarSlot)) ? w.inventoryEnd - 9 + bot.quickBarSlot : -1;
function freeSlots(bot) { return U().freeSlots(bot); }
// 1.28.4: some servers stop taking shulker boxes in an area (box-areas.js): don't pack what can't be stored.
function boxRoom() { try { return require('../storage/placement').boxRoom(); } catch { return true; } }
function spotOf() { return compactConfig().spot || null; }

// Take one compacted box (index row b) into the bot's inventory, put it down, empty it into the
// bot's inventory, break it and pick the empty box up. Returns {items: Map fp->count, box: fp}.
async function unpackBox(bot, b, report = () => {}) {
  const chest = registry.list().find(c => c.id === b.chest_id);
  if (!chest) throw Error(`Chest #${b.chest_id} is no longer registered`);
  const stacks = b.stacks ?? db.prepare('SELECT COUNT(*) AS n FROM shulker_contents WHERE chest_id=? AND slot=?').get(b.chest_id, b.slot).n;
  if (freeSlots(bot) < stacks + 1) throw Error(`Not enough free inventory slots to unpack a shulker box (${stacks + 1} needed, ${freeSlots(bot)} free)`);
  const r = await S().take(bot, i => fp(i) === b.box_fingerprint, 1, { what: 'a packed shulker box', chestsFor: () => [chest], maxChests: 1, report });
  if (!r.taken) throw Error(`The packed shulker box is no longer in ${label(chest)}; it will be rescanned`);
  const box = (bot.inventory.items() || []).find(i => fp(i) === b.box_fingerprint);
  if (!box) throw Error('The packed shulker box is not in the bot\'s inventory');
  const before = new Map(); for (const i of bot.inventory.items()) before.set(fp(i), (before.get(fp(i)) || 0) + i.count);
  report({ stage: `unpacking a ${box.name}` });
  const p = await U().place(bot, box, box.name, { at: spotOf() });
  if (!p) throw Error('No free spot to put the shulker box down (it needs air with air above, on a plain solid block). Set a shulker work spot on the Trash & compacting page.');
  await U().emptyAndCollect(bot, p, box.name, report);
  const items = new Map();
  for (const i of bot.inventory.items()) { const f = fp(i); const d = i.count - (before.get(f) || 0); if (d > 0) items.set(f, (items.get(f) || 0) + d); }
  log('info', `Unpacked a ${box.name} from ${label(chest)} (#${chest.id}): ${[...items.values()].reduce((a, n) => a + n, 0)} items`);
  return { items };
}
// Unpack boxes (from boxes() rows) until `need` items came out, and store what came out back
// into Storage loose. keepOthers: store only what the boxes held (the bot carries other
// items for a plugin); else store the whole inventory.
async function unpackFor(bot, { boxes, need, report = () => {}, keepOthers = false }) {
  let got = 0, n = 0; const keys = new Set(), tried = new Set();
  while (got < need && n < 10) {
    cancel.check();
    const b = boxes().filter(x => !tried.has(`${x.chest_id}:${x.slot}`))[0];
    if (!b) break;
    tried.add(`${b.chest_id}:${b.slot}`);
    const g = db.prepare('SELECT group_key FROM shulker_contents WHERE chest_id=? AND slot=? LIMIT 1').get(b.chest_id, b.slot)?.group_key;
    const r = await unpackBox(bot, b, report); n++;
    if (g) keys.add(g);
    got += b.count || 0;
    const res = await require('./self-sort').sortOwnInventory(bot, report, keepOthers ? { only: r.items } : {});
    if (res.remaining) log('warn', `Unpacked shulker box: ${res.message}`);
  }
  refreshHolds([...keys]);
  return { boxes: n, items: got };
}
// Pack 27 stacks of a group (planCompact entry) into an empty shulker box from storage.
async function packGroup(bot, g, report = () => {}) {
  const amount = g.stackSize > 1 ? BOX * g.stackSize : BOX;
  const boxChests = () => [...new Map(emptyBoxRows().map(r => [r.chest.id, r.chest])).values()];
  const box = await S().take(bot, i => SB.empty(i) && S().plainItem(i, bot.registry), 1, { what: 'an empty shulker box', chestsFor: boxChests, report });
  if (!box.taken) return { packed: 0, reason: 'no empty shulker box could be taken' };
  const sameGroup = i => !!i && !SB.isShulker(i) && SB.groupKey(describeItem(i, bot.registry)) === g.key;
  const itemChests = () => [...new Map(looseRows({ name: g.name }).filter(r => groupKeyOf(r.d) === g.key).map(r => [r.chest.id, r.chest])).values()];
  const got = await S().take(bot, sameGroup, amount, { what: g.label, chestsFor: itemChests, report, maxChests: 60 });
  if (got.taken < Math.min(amount, g.stackSize > 1 ? g.stackSize * BOX / 2 : BOX / 2)) return { packed: 0, reason: `only ${got.taken} ${g.label} could be taken (the index was out of date)` };
  const empty = (bot.inventory.items() || []).find(i => SB.empty(i) && S().plainItem(i, bot.registry));
  if (!empty) throw Error('The empty shulker box is not in the bot\'s inventory');
  report({ stage: `packing ${g.label} into a ${empty.name}` });
  const p = await U().place(bot, empty, empty.name, { at: spotOf() });
  if (!p) return { packed: 0, reason: 'no free spot to put the shulker box down (set a shulker work spot)' };
  let packed = 0;
  const t = T();
  await U().holdFood(bot);
  await require('../bot/chest-access').open(bot, { id: null, name: 'Shulker box being packed', role: 'unpack', x: p.x, y: p.y, z: p.z }).then(async w => {
    try {
      await wait(require('../config/speed').profile().openSettleMs);
      const hand = handSlotOf(bot, w);
      const slots = t.playerSlots(w).filter(s => s !== hand && sameGroup(w.slots[s])).slice(0, w.inventoryStart);
      const before = t.totals(w), inBox = () => w.containerItems().reduce((n, i) => n + i.count, 0), start = inBox();
      await t.shiftMany(bot, w, slots);
      packed = inBox() - start;
      const after = t.totals(w); let lost = 0; for (const [k, v] of before) lost += Math.max(0, v - (after.get(k) || 0));
      if (lost) throw Error(`${lost} items went missing while packing the shulker box; stopped`);
      if (w.containerItems().some(i => !sameGroup(i))) throw Error('Something else went into the shulker box; stopped');
    } finally { if (bot.currentWindow === w) await t.closeWindow(bot, w); }
  });
  // 1.26.12: say what is in the box, so one that can't be picked back up is named (and found
  // on another bot if one of ours picked it up).
  const picked = await U().breakAndCollect(bot, p, empty.name, report, { filled: packed > 0, expect: packed > 0 ? { name: g.name, count: packed, label: `${packed} ${g.label}` } : null });
  if (!packed) return { packed: 0, reason: 'the shulker box took nothing (the server ignored the clicks?)' };
  log('info', `Packed ${packed} ${g.label} into a ${empty.name}${picked?.holder ? ` (${picked.holder} picked the box up; it ${picked.sentHome ? 'brings it to the dump chest' : 'sorts it into storage'})` : ''}`);
  return { packed };
}

// Put the items matching match(item) from the bot's inventory into the Trash chest or the
// /trash window. Returns how many left the bot.
// 1.26.9 (2026-12-26): a full Trash chest isn't an error any more. dispose() stops and returns
// what went in (state.full = true); with nothing in at all it throws a 'TrashFull' error, which
// runTrash() turns into a 5-minute wait while the chest drains into the lava. Before, it failed
// the upkeep task about every minute and the part already trashed was never counted.
const trashFullError = cfg => Object.assign(Error(cfg.method === 'command' ? `The ${cfg.command} window is full` : 'The Trash chest is full'), { name: 'TrashFull' });
const TRASH_FULL_WAIT_MS = 5 * 60000;
let trashFullUntil = 0;
const trashWaiting = () => Date.now() < trashFullUntil;
const noteTrashFull = () => { trashFullUntil = Date.now() + TRASH_FULL_WAIT_MS; };
async function dispose(bot, match, cfg, report = () => {}, state = {}) {
  const t = T();
  const count = () => (bot.inventory.items() || []).filter(i => i.slot >= 9 && i.slot < 45 && i.slot !== 36 + bot.quickBarSlot && match(i)).reduce((n, i) => n + i.count, 0);
  let gone = 0;
  for (let round = 0; round < 6 && count(); round++) {
    cancel.check();
    const start = count();
    const into = async w => {
      try {
        await wait(require('../config/speed').profile().openSettleMs);
        const hand = handSlotOf(bot, w);
        const free = Array.from({ length: w.inventoryStart }, (_, i) => i).filter(s => !w.slots[s]).length;
        const slots = t.playerSlots(w).filter(s => s !== hand && w.slots[s] && match(w.slots[s])).slice(0, Math.max(1, free));
        if (!free) { state.full = true; return; }
        await t.shiftMany(bot, w, slots);
      } finally { if (t.canCloseWindow(bot, w)) await t.closeWindow(bot, w); }
    };
    if (cfg.method === 'command') {
      report({ stage: `opening ${cfg.command}` });
      if (bot.currentWindow) throw Error('Close the current container first');
      const opened = new Promise((resolve, reject) => {
        const on = w => { clearTimeout(timer); resolve(w); };
        const timer = setTimeout(() => { bot.removeListener('windowOpen', on); reject(Error(`${cfg.command} didn't open a window within 10 s (check the command on the Trash & compacting page)`)); }, 10000);
        bot.once('windowOpen', on);
      });
      bot.chat(cfg.command);
      await into(await opened);
    } else {
      const chest = trashChest(cfg);
      if (!chest) throw Error('No Trash chest: name a chest "Trash" (it is found when scanned) or pick one on the Trash & compacting page');
      report({ stage: `putting items into ${label(chest)}` });
      await U().holdFood(bot);
      const w = await require('../bot/chest-access').open(bot, { ...chest, role: 'trash', enabled: 1 });   // a Trash chest is usually role Ignored
      await into(w);
    }
    const n = start - count();
    if (state.full) { if (gone > 0) break; throw trashFullError(cfg); }
    if (n <= 0) throw Error(cfg.method === 'command' ? `${cfg.command} didn't take anything` : 'The Trash chest didn\'t take anything (full?)');
    gone += n;
  }
  return gone;
}
// Lifetime count of everything trashed (the owner, 2026-12-15), settings key storage_trash_stats:
// { total, since, items: { label: count } }. Written after every confirmed trash trip.
// recent: the last 50 trash trips, newest first [{label, n, at}] (the page shows 5).
function trashStats() { const s = getJson('storage_trash_stats', { total: 0, since: null, items: {}, recent: [] }); s.items = s.items && typeof s.items === 'object' ? s.items : {}; s.recent = Array.isArray(s.recent) ? s.recent : []; return s; }
function recordTrashed(label, n) {
  if (!(n > 0)) return;
  const s = trashStats();
  s.total = (Number(s.total) || 0) + n; s.since = s.since || new Date().toISOString();
  s.items[label] = (Number(s.items[label]) || 0) + n;
  s.recent = [{ label, n, at: new Date().toISOString() }, ...s.recent].slice(0, 50);
  setJson('storage_trash_stats', s);
}
// Trash everything over the limits. Leftovers (Trash chest full) go back into Storage.
async function runTrash(bot, report = () => {}, yieldTo = () => null) {
  const cfg = trashConfig(); if (!cfg.rules.length) return { trashed: 0, lines: [] };
  if (trashWaiting()) return { trashed: 0, lines: [], waiting: `the Trash chest was full; next try in ${Math.ceil((trashFullUntil - Date.now()) / 60000)} min` };
  let trashed = 0, trips = 0, full = false; const lines = [];
  for (const p of planTrash(cfg)) {
    if (full) break;
    if (p.rule.sell) continue;   // runSell
    if (!p.excess || trips >= MAX_TRASH_TRIPS) continue;
    if (yieldTo()) break;
    // Several storage bots (1.24.0): one bot per rule, so nothing is trashed past its keep limit.
    const unit = unitOf.trash(p.rule);
    if (!L().takeUnit(bot, unit)) continue;
    try {
    const rule = p.rule, name = rule.label || rule.name;
    const match = i => ruleMatches(rule, describeItem(i, bot.registry));
    let left = p.excess;
    if (p.inLoose < left && p.inBoxes) {
      const boxes = () => boxedRows().filter(r => ruleMatches(rule, r.d)).reduce((m, r) => { const k = `${r.chest.id}:${r.slot}`; if (!m.has(k)) m.set(k, { chest_id: r.chest.id, slot: r.slot, box_fingerprint: r.boxFingerprint, count: 0 }); m.get(k).count += r.count; return m; }, new Map());
      await unpackFor(bot, { boxes: () => [...boxes().values()], need: left - p.inLoose, report });
    }
    let done = 0;
    while (left > 0 && trips < MAX_TRASH_TRIPS && !yieldTo()) {
      cancel.check(); trips++;
      const stack = stackOf(looseRows().find(r => ruleMatches(rule, r.d))?.d);
      const cap = Math.max(0, freeSlots(bot) - 1) * stack;
      const chestsFor = () => [...new Map(looseRows().filter(r => ruleMatches(rule, r.d)).map(r => [r.chest.id, r.chest])).values()];
      const got = cap ? await S().take(bot, match, Math.min(left, cap), { what: name, chestsFor, report, maxChests: 60 }) : { taken: 0 };
      if (!got.taken) break;
      const state = {};
      let n;
      try { n = await dispose(bot, match, cfg, report, state); }
      catch (e) { if (e.name !== 'TrashFull') throw e; n = 0; state.full = true; }
      done += n; left -= n;
      recordTrashed(name, n);
      if (state.full) { full = true; break; }
      if (n < got.taken) break;
    }
    if (done) { trashed += done; lines.push(`${done} ${name}`); log('info', `Trashed ${done} ${name} (kept ${rule.keep})`); }
    } finally { L().dropUnit(bot, unit); }
  }
  if (!full) return { trashed, lines };
  noteTrashFull();
  log('info', `The Trash chest is full; trashing waits ${TRASH_FULL_WAIT_MS / 60000} min for it to drain`);
  return { trashed, lines, waiting: `the Trash chest is full; trying again in ${TRASH_FULL_WAIT_MS / 60000} min` };
}
// ---- selling (1.28.4) ----
// A sell rule waits for a whole stack over its limit, and for hours after the server refused the item.
const SELL = () => require('./sell');
const sellStack = p => stackOf(looseRows({ name: p.rule.name }).find(r => ruleMatches(p.rule, r.d))?.d || boxedRows().find(r => ruleMatches(p.rule, r.d))?.d);
const overLimit = p => p.rule.sell ? p.excess >= 64 && !SELL().waiting(p.rule) : p.excess > 0 && !trashWaiting();
async function runSell(bot, report = () => {}, yieldTo = () => null) {
  const cfg = trashConfig(), lines = []; let sold = 0, earned = 0, trips = 0;
  for (const p of planTrash(cfg)) {
    if (!p.rule.sell || !overLimit(p) || trips >= MAX_TRASH_TRIPS) continue;
    if (yieldTo()) break;
    const rule = p.rule, name = rule.label || rule.name, unit = unitOf.trash(rule);
    if (!L().takeUnit(bot, unit)) continue;
    let done = 0, money = 0;
    try {
      const match = i => ruleMatches(rule, describeItem(i, bot.registry)), stack = sellStack(p);
      const inBoxes = () => { const m = new Map(); for (const r of boxedRows()) if (ruleMatches(rule, r.d)) { const k = `${r.chest.id}:${r.slot}`; if (!m.has(k)) m.set(k, { chest_id: r.chest.id, slot: r.slot, box_fingerprint: r.boxFingerprint, count: 0 }); m.get(k).count += r.count; } return [...m.values()]; };
      while (trips < MAX_TRASH_TRIPS && !yieldTo()) {
        cancel.check(); trips++;
        // Counted again each trip: other bots take and bring the same item meanwhile. Whole stacks only.
        const now = planTrash({ rules: [rule] })[0], most = Math.floor(now.excess / stack) * stack;
        if (most <= 0) break;
        const cap = Math.max(0, freeSlots(bot) - 1) * stack; if (!cap) break;
        const chestsFor = () => [...new Map(looseRows({ name: rule.name }).filter(r => ruleMatches(rule, r.d)).map(r => [r.chest.id, r.chest])).values()];
        let got = 0;
        if (now.inLoose >= stack) got = (await S().take(bot, match, Math.min(most, cap, Math.floor(now.inLoose / stack) * stack), { what: name, chestsFor, report, maxChests: 60 })).taken;
        else {
          // Nothing loose any more: open one box and sell straight from it. The empty box is stored after.
          const b = inBoxes().find(x => x.count <= most); if (!b) break;
          await unpackBox(bot, b, report); got = b.count;
        }
        if (!got) break;
        const r = await SELL().sellStacks(bot, rule, { command: cfg.sellCommand, most, stop: yieldTo, report });
        done += r.sold; money += r.money;
        await require('./self-sort').sortOwnInventory(bot, report);
        if (r.refused || r.sold < Math.min(got, most)) break;
      }
    } finally { L().dropUnit(bot, unit); }
    if (done) { sold += done; earned += money; lines.push(`${done} ${name}`); log('info', `Sold ${done} ${name}${money ? ` for ${Math.round(money * 100) / 100}` : ''} (kept ${rule.keep})`); }
  }
  return { sold, earned, lines };
}
// The storage_upkeep task: trash first, then compact (a few boxes per run).
async function upkeep(payload = {}, task, report = () => {}) {
  const bot = require('../host/connection').getBot();
  if (!bot?.entity) throw Error('The storage bot is not in the world');
  // Sorting comes first (the owner): stop between steps when a sort is waiting, and after 3 minutes
  // so the Drop-Off check (which can't run while this task does) gets a turn. The next check
  // queues this task again if there is more to do.
  const started = Date.now(), sortFirst = typeof payload.yieldTo === 'function' ? payload.yieldTo : () => null;
  const yieldTo = () => sortFirst(Date.now() - started) || (Date.now() - started > 180000 ? 'the Drop-Off chests get checked every 3 minutes' : null), out = [];
  let paused = null;
  try { U().clearReturned?.(); } catch (e) { log('warn', 'Could not tidy the list of missed shulker boxes', { error: e.message }); }
  try { await U().resume(bot, report); } catch (e) { if (e instanceof cancel.CancelledError) throw e; log('warn', 'Could not finish a shulker box left from an earlier run', { error: e.message }); }
  try {
    if (!yieldTo() && L().takeUnit(bot, unitOf.evict)) {
      try { const n = await evictMixedBoxes(bot, report); if (n) out.push(`moved ${n} mixed shulker box(es) to the Drop-Off chest to be unpacked`); }
      finally { L().dropUnit(bot, unitOf.evict); }
    }
    if (payload.trash !== false && trashConfig().enabled) {
      const r = await runTrash(bot, report, yieldTo);
      out.push([r.trashed ? `trashed ${r.lines.join(', ')}` : (r.waiting ? '' : 'nothing to trash'), r.waiting].filter(Boolean).join('; '));
    }
    if (payload.trash !== false && trashConfig().enabled && !yieldTo()) {
      const r = await runSell(bot, report, yieldTo);
      if (r.sold) out.push(`sold ${r.lines.join(', ')}${r.earned ? ` for ${Math.round(r.earned * 100) / 100}` : ''}`);
    }
    paused = yieldTo();
    if (!paused && payload.compact !== false && compactConfig().enabled && !boxRoom()) out.push('nothing packed: no Storage chest can take another shulker box');
    else if (!paused && payload.compact !== false && compactConfig().enabled) {
      const { plan, short } = planCompact();
      let made = 0; const lines = [];
      for (const g of plan) {
        if (paused || made >= (payload.maxBoxes || MAX_BOXES_PER_RUN)) break;
        // One bot per item group (1.24.0); another bot packs the next group meanwhile.
        const unit = unitOf.pack(g);
        if (!L().takeUnit(bot, unit)) continue;
        try {
          for (let k = 0; k < g.boxes && made < (payload.maxBoxes || MAX_BOXES_PER_RUN); k++) {
            cancel.check();
            if ((paused = yieldTo())) break;
            const r = await packGroup(bot, g, report);
            await require('./self-sort').sortOwnInventory(bot, report);
            if (!r.packed) { log('warn', `Compacting ${g.label}: ${r.reason}`); break; }
            made++; lines.push(g.label);
          }
        } finally { L().dropUnit(bot, unit); }
      }
      out.push(made ? `packed ${made} shulker box(es): ${[...new Set(lines)].join(', ')}` : 'nothing to compact');
      if (short) out.push(`${short} more box(es) wanted but no empty shulker boxes left in storage`);
    }
  } finally {
    // Whatever is still carried (a full Trash chest, a failed pack) goes back into Storage.
    if (!bot.currentWindow && !bot.inventory?.selectedItem && !require('../plugin/tasks').hold()) {
      try { await require('./self-sort').sortOwnInventory(bot, report); } catch (e) { if (e instanceof cancel.CancelledError) throw e; log('warn', 'Could not put items back after trash/compacting', { error: e.message }); }
    }
  }
  if (paused) out.push(`paused because ${paused}; it carries on after sorting`);
  const message = `Trash & compacting: ${out.join('; ') || 'both off'}`;
  log('info', message);
  return { message };
}
// Work units several storage bots can share (1.24.0): one per trash rule over its limit, one
// per item group to pack, one for moving mixed boxes out.
const L = () => require('../storage/leases');
const unitOf = {
  trash: rule => `trash:${rule.match}:${rule.fingerprint || rule.group || rule.name}`,
  pack: g => `pack:${g.key}`,
  evict: 'evict-mixed'
};
// How many units are waiting that no bot works on (bot: the asking bot, for unitTaken).
function freeUnits(bot) {
  let n = 0;
  try {
    const free = k => !bot || !L().unitTaken(bot, k);
    if (U().enabled() && mixedBoxRows().length && free(unitOf.evict) && !require('./sorting-engine').unpackFailedRecently() && require('../plugin/tasks').dropoffFreeSlots() > 9) n++;
    const t = trashConfig();
    if (t.enabled) { const bin = t.method === 'command' || !!trashChest(t); n += planTrash(t).filter(p => (p.rule.sell || bin) && overLimit(p) && free(unitOf.trash(p.rule))).length; }
    if (compactConfig().enabled && boxRoom()) n += planCompact().plan.filter(g => free(unitOf.pack(g))).length;
  } catch (e) { log('warn', 'Trash/compacting check failed', { error: e.message }); }
  return n;
}
// Anything to do right now? (for the automatic check)
// 1.26.11 (2026-12-26): hasWork() runs for every storage bot every 2 s, and each time it went
// through every index row for the trash rules and for mixed boxes (1.3% of all CPU in the 12-26
// profile, about 16k rows). Those answers only change when the index changes (its generation) or
// the trash / compacting settings do, so they are kept until then; at most 10 s, for changes that
// don't touch the index (a chest switched off, a new role). The cheap checks still run every time.
const WORK_MEMO_MS = 10000;
const workMemo = new Map();   // which check -> { key, at, v }
function memoFact(name, key, fn) {
  const now = Date.now(), m = workMemo.get(name);
  if (m && m.key === key && now - m.at < WORK_MEMO_MS) return m.v;
  const v = fn(); workMemo.set(name, { key, at: now, v }); return v;
}
function hasWork() {
  try {
    const g = IX().generation();
    if (U().enabled() && memoFact('mixed', g, () => mixedBoxRows().length) && !require('./sorting-engine').unpackFailedRecently() && require('../plugin/tasks').dropoffFreeSlots() > 9) return true;
    const t = trashConfig();
    if (t.enabled) { const bin = t.method === 'command' || !!trashChest(t); if (memoFact('trash', `${g}|${JSON.stringify(t)}`, () => planTrash(t).filter(p => p.excess > 0)).some(p => (p.rule.sell || bin) && overLimit(p))) return true; }
    const c = compactConfig();
    if (c.enabled && memoFact('compact', `${g}|${JSON.stringify(c)}`, () => planCompact().plan.length > 0 && boxRoom())) return true;
  } catch (e) { log('warn', 'Trash/compacting check failed', { error: e.message }); }
  return false;
}
module.exports = { mixedBoxRows, evictMixedBoxes, THRESHOLD, BOX, KEEP, trashStats, recordTrashed, trashConfig, setTrashConfig, compactConfig, setCompactConfig, looseRows, boxedRows, looseGroups, emptyBoxRows,
  ruleMatches, planTrash, trashChest, planCompact, eligible, refreshHolds, holds, unpackBox, unpackFor, packGroup, dispose, runTrash, runSell, overLimit, upkeep, hasWork, freeUnits, unitOf, trashWaiting, noteTrashFull };
