// Storage task types, the per-task preparation that used to live in the core
// queue (empty own inventory, hunger checkpoint, automatic sort recovery), and
// the storage plugin's scheduled checks.
const holds=require('../storage/holds');
const conn = require('../host/connection');
const cancellation = require('../host/cancellation');
const db = require('../host/database');
const tasks = require('../host/tasks');
const { log } = require('../host/logger');
const settings = require('../config/settings');
const registry = require('../storage/chest-registry');

// Pickups and deliveries need an empty inventory first.
const EMPTY_INVENTORY_FIRST = ['sort_dropoff','sort_dropoffs','deliver','consolidate_storage','storage_upkeep','unpack_items','stock_food_chest'];
// Tasks that skip the pre-handler hunger checkpoint (they eat inside, or must run hungry).
const NO_HUNGER_GATE = ['sort_inventory','recover_sort','auto_eat','discover_scan','scan_all','scan_chest'];
// Refused while a transfer hold is unresolved.
const BLOCKED_BY_HOLD = ['deliver','sort_dropoff','sort_dropoffs','sort_inventory','consolidate_storage','storage_upkeep','unpack_items','stock_food_chest'];
// Only sorting holds can be reconciled and retried automatically. Never replay a delivery.
const AUTO_RECOVER = ['sort_dropoff','sort_dropoffs','sort_inventory','consolidate_storage'];
// Interrupted by a restart, these go back in the queue and carry on (storage 1.23.0, core rc.60).
// They work from what is in the chests now, so running them again is safe. Deliveries resume
// from the count they had delivered. Drop-Off checks and idle eating just run again on their own.
const RESUME = ['sort_dropoff','sort_dropoffs','sort_inventory','consolidate_storage','storage_upkeep','unpack_items','recover_sort','scan_all','scan_chest','discover_scan','stock_food_chest'];
// A delivery another plugin asked for (crafting, librarian) is asked for again by that plugin
// after a restart, so only the deliveries asked for on the dashboard resume.
function resumeDelivery(payload, task) {
  if (payload.requester) return null;
  let progress = {}; try { progress = JSON.parse(task.progress || '{}'); } catch {}
  const done = progress.phase === 'delivery' ? Number(progress.done) || 0 : 0;
  return { ...payload, alreadyDelivered: Math.max(Number(payload.alreadyDelivered) || 0, done) };
}
// Cancelling these, even while queued, pauses automatic work.
const PAUSE_ON_CANCEL = ['sort_dropoff','sort_dropoffs','monitor_dropoffs','sort_inventory','recover_sort','consolidate_storage','storage_upkeep'];

const hold = () => holds.get();
const restartHold = () => !!require('../automation/sort-recovery').restartHold?.();
const pending = types => tasks.active(types).length > 0;
const state = { lastSelfSort: 0, lastScheduledRecovery: 0, lastUpkeep: 0, dropLeftAfterSort: 0 };

// ---- Several storage bots (storage 1.24.0, core rc.65) ----
// The storage bot and its helpers each run their own queue lane. Every task runs as its bot
// (getBot(), holds and journals are that bot's). These task types may run on any storage bot;
// the rest stay on the storage bot unless a task is pinned to a bot (its own recovery,
// inventory emptying and eating).
const LANES_ANY = ['sort_dropoff','sort_dropoffs','deliver','unpack_items','storage_upkeep','consolidate_storage','monitor_dropoffs','scan_chest','scan_all','discover_scan','stock_food_chest'];
// At most one of these runs at a time, on any bot.
const EXCLUSIVE = { consolidate_storage: true, monitor_dropoffs: true, scan_all: 'scan', discover_scan: 'scan', stock_food_chest: true };
const myId = () => (typeof conn.id === 'function' ? conn.id() : null);
const asBot = (id, fn) => (typeof conn.runAs === 'function' && id != null ? conn.runAs(id, fn) : fn());
// Every storage bot's lane; an older core has just the storage bot's.
function lanes() {
  try { const l = tasks.lanes?.(); if (Array.isArray(l) && l.length) return l; } catch {}
  return [{ botId: myId(), primary: true, online: conn.getState().status === 'online', busy: tasks.busy(), taskId: null }];
}
// Queued or running tasks this bot runs (or would run): pinned to it, or unpinned and allowed in its lane.
function forLane(rows, lane) { return rows.filter(t => t.pin != null ? t.pin === lane.botId : (lane.primary || LANES_ANY.includes(t.type)) && (t.bot_id == null || t.status === 'queued' || t.bot_id === lane.botId)); }
const laneState = new Map();
const stateOf = lane => lane.primary ? state : (laneState.get(lane.botId) || laneState.set(lane.botId, { lastSelfSort: 0, lastScheduledRecovery: 0 }).get(lane.botId));
// The storage bot's tasks are enqueued as before; a helper's are pinned to it.
const enqueueFor = (lane, type, payload) => lane.primary ? tasks.enqueue(type, payload) : tasks.enqueue(type, payload, { botId: lane.botId });
// Another storage bot is free, or already sorting: this bot need not stop for the Drop-Off.
function othersCover() {
  const me = myId(), sorting = new Set(tasks.active(['sort_dropoff','sort_dropoffs']).filter(t => t.status === 'running').map(t => t.id));
  // A free bot must also be able to start a task (no open window, not hiding): 1.24.4.
  const ready = l => { try { return !tasks.blocker?.(l.botId); } catch { return false; } };
  return lanes().some(l => l.botId !== me && l.online && (sorting.has(l.taskId) || (!l.busy && ready(l))));
}
// Items waiting in Drop-Off chests (index). Sorting them comes before trash & compacting (the owner,
// 2026-12-15): those wait while a sort is queued or new items arrived since the last sort.
function dropoffPending() { try { return db.prepare("SELECT COALESCE(SUM(cc.count),0) AS n FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id WHERE c.role='dropoff' AND c.enabled=1").get().n; } catch { return 0; } }
const SORT_TASKS = ['sort_dropoff','sort_dropoffs','monitor_dropoffs','sort_inventory','recover_sort'];
// elapsed: how long the asking task has run. A queued sort stops it right away; a queued
// Drop-Off check (it may find nothing) only after 2 minutes, so long tasks still get work done.
function sortFirst(elapsed = Infinity) {
  if (othersCover()) return null;
  const mine = rows => { const me = myId(); return rows.filter(t => t.pin == null || t.pin === me); };
  if (dropoffWaiting(elapsed) || mine(tasks.active(SORT_TASKS.filter(t => t !== 'monitor_dropoffs'))).some(t => t.status === 'queued')) return 'a sort is waiting';
  const n = dropoffPending();
  if (settings.autoSort && n > state.dropLeftAfterSort) return 'new items are in the Drop-Off chest';
  return null;
}

// 1.29.19: a scan of a big storage takes many minutes, and what the bot carries is out of everybody's reach for
// that long. So it starts with an empty bag, also when it goes on after a sort or a restart. A sort that failed
// right before it leaves its transfer open; until that is cleaned up the bot neither unloads nor eats. Live
// (2026-12-31) a bot scanned 557 chests like that, hungry, with the crew's quartz and pistons in its bag.
// Reading the chests works either way, so what can't be put away doesn't stop the scan.
const LONG_SCANS = ['scan_all', 'discover_scan'];
async function emptyForScan(task, report) {
  const recovery = require('../automation/sort-recovery'), selfSort = require('../automation/self-sort');
  const attempt = async (what, fn) => { try { return await fn(); } catch (e) { cancellation.check(); if (e instanceof cancellation.CancelledError) throw e; log('warn', `Task #${task.id}: ${what} before the scan didn't work`, { error: e.message }); return false; } };
  let unloaded = false;
  const cleanUp = async () => {   // the strict look first (sorting only), then the lenient one, as before a sort
    for (let i = 0; i < 3 && hold(); i++) {
      if (recovery.leftover?.()) recovery.markLeftover?.();
      if (!recovery.canAutoRecover?.()) return;
      unloaded = !!await attempt('cleaning up an earlier transfer', () => recovery.recoverAndUnload(conn.getBot(), report));
      if (hold() && !restartHold()) recovery.markAttempted?.();
    }
  };
  await cleanUp();
  const storage = () => registry.list().some(c => c.enabled && c.role === 'storage' && c.last_scanned_at);
  if (!unloaded && !hold() && settings.autoEmptyInventory && storage() && selfSort.hasCargo(conn.getBot())) {
    await attempt('emptying the bag', () => selfSort.sortOwnInventory(conn.getBot(), report));
    await cleanUp();
  }
  const bot = conn.getBot();
  if (bot?.currentWindow || bot?.inventory?.selectedItem) throw Error('An earlier transfer left a container open or an item on the cursor; the scan can\'t start');
}

function prepared(type, handler) {
  return async (payload, task, report) => {
    let bot = conn.getBot();
    // 1.24.3: a storage bot far from the storage chests (a helper that just joined, or back from
    // hiding at /spawn) goes home first.
    await require('../bot/go-home').ensureHome(bot, report);
    await require('../bot/go-home').intoRoom(bot, report);
    // A transfer interrupted by a restart is cleaned up first, whichever task runs next.
    // A hold left over from a failed transfer (1.24.2): a sorting hold gets the strict reconcile
    // first; anything it can't prove, and every other kind, gets the lenient clean-up below.
    if (BLOCKED_BY_HOLD.includes(type) && hold() && !restartHold()) {
      const recovery = require('../automation/sort-recovery');
      if (!(recovery.leftover ? recovery.leftover() : true)) {
        try { await recovery.recoverAndUnload(bot, report); }
        catch (e) { if (e instanceof cancellation.CancelledError) throw e; recovery.markAttempted(); log('warn', `Task #${task.id}: sorting recovery could not verify everything; cleaning up leniently`, { error: e.message }); }
        cancellation.check(); bot = conn.getBot();
      }
      if (hold()) recovery.markLeftover?.();
    }
    if (BLOCKED_BY_HOLD.includes(type) && restartHold()) {
      const r = await require('../automation/sort-recovery').recoverAndUnload(bot, report);
      cancellation.check(); bot = conn.getBot();
      if (type === 'deliver' && r?.taskId === task.id && r.delivered) payload = { ...payload, alreadyDelivered: (Number(payload.alreadyDelivered) || 0) + r.delivered };
    }
    if (BLOCKED_BY_HOLD.includes(type) && hold()) throw Error('An earlier transfer could not be cleaned up after 3 tries (see the Activity Log); it is tried again 10 minutes after the last try, or use Recover Sorting on the Task Queue page');
    if (LONG_SCANS.includes(type)) { await emptyForScan(task, report); cancellation.check(); bot = conn.getBot(); }
    const execute = async () => {
      // Free inventory before hunger restock or new pickup/delivery operations.
      if (EMPTY_INVENTORY_FIRST.includes(type)) {
        const result = await require('../automation/self-sort').sortOwnInventory(bot, report);
        if (result.remaining) throw Error(result.message + '; cannot start another pickup until inventory is empty');
      }
      if (!NO_HUNGER_GATE.includes(type)) await require('../automation/food').checkpoint(bot);
      return await handler(payload, task, report);
    };
    try { return await execute(); }
    catch (err) {
      if (!cancellation.requested() && AUTO_RECOVER.includes(type) && hold()) {
        const recovery = require('../automation/sort-recovery');
        if (!recovery.canAutoRecover() || conn.getBot() !== bot) throw err;
        log('warn', `Task #${task.id}: attempting automatic sorting recovery`, { error: err.message });
        try { await recovery.recoverAndUnload(bot, report); cancellation.check(); bot = conn.getBot(); return await execute(); }
        catch (e) { recovery.markAttempted(); throw e; }
      }
      throw err;
    }
  };
}

function define(type, handler, options = {}) {
  const share = LANES_ANY.includes(type) ? { lanes: 'any', ...(EXCLUSIVE[type] ? { exclusive: EXCLUSIVE[type] } : {}) } : {};
  tasks.register(type, prepared(type, handler), { pauseOnCancel: PAUSE_ON_CANCEL.includes(type), resume: RESUME.includes(type) || undefined, ...share, ...options });
}

// Scans that wait although the one that starts now reads the same chests: up to 1.29.17 a base's own storage
// queued one full scan for every few chests that were built.
const scanPayload = t => { try { return JSON.parse(t.payload || '{}') || {}; } catch { return {}; } };
function dropCovered(payload, task) {
  const full = !payload?.onlyNew && !payload?.chestIds;
  const extra = tasks.active('scan_all').filter(t => t.status === 'queued' && t.id !== task?.id && (full ? !scanPayload(t).chestIds : scanPayload(t).onlyNew && !scanPayload(t).chestIds));
  let n = 0; for (const t of extra) n += db.prepare("UPDATE tasks SET status='cancelled',error=?,completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'").run('Not needed: the scan that runs now reads those chests too', t.id).changes;
  if (n) log('info', `Dropped ${n} waiting chest scan${n > 1 ? 's' : ''}: the one that starts now reads those chests too`);
}
// A scan of the whole storage that waits or runs. One that only looks into new chests doesn't count.
const fullScan = () => tasks.active(['discover_scan', 'scan_all']).find(t => !scanPayload(t).onlyNew);

function registerTasks() {
  const food = require('../automation/food');
  const scanner = require('../storage/chest-scanner');
  const { sortDropoff, sortAllDropoffs, monitorDropoffs } = require('../automation/sorting-engine');
  const { deliver } = require('../requests/delivery-manager');
  const selfSort = require('../automation/self-sort');
  const recovery = require('../automation/sort-recovery');

  // A hold left by a restart doesn't refuse tasks: prepared() cleans it up before they start.
  // 1.24.2 (the owner: requests kept failing with "Transfer recovery required"): no task is refused for
  // a hold any more. The bot is about to start a task, so a hold it still has is left over from a
  // failed transfer; prepared() cleans it up before the task starts.

  define('scan_chest', async (payload, task, report) => { report({phase:"inventory",stage:"Checking hunger and chest",done:0,total:1,scanned:0,failed:0}); await food.checkpoint(conn.getBot(),{allowUnavailable:true}); const result=await scanner.scanOne(registry.list().find(c => c.id === Number(payload.chestId)));report({phase:"inventory",done:1,total:1,scanned:1,failed:0});return result; });
  define('auto_eat', async()=>{await food.idle(conn.getBot());return {message:food.getStatus().message};});
  // 1.29.18: a scan stops between two chests for a waiting Drop-Off sort; the rest of it is queued behind that.
  const carryOn = r => { if (r?.next) { cancellation.check(); tasks.enqueue('scan_all', r.next); delete r.next; } return r; };
  define('scan_all', async (payload,task,report) => { dropCovered(payload, task); return carryOn(await scanner.scanAll(report, { payload, stop: dropoffWaiting })); });
  define('discover_scan', async (payload,task,report) => carryOn(await scanner.discoverAndScan(payload.radius,report,{ stop: dropoffWaiting })));
  // What a sort couldn't move (no room) stays in the dump: don't let that hold up trash & compacting.
  const remember = fn => async (...a) => { try { return await fn(...a); } finally { state.dropLeftAfterSort = dropoffPending(); warnIfFull(); } };
  define('sort_dropoff', remember(sortDropoff), { priority: 0 });
  define('sort_dropoffs', remember(sortAllDropoffs), { priority: 0 });
  define('deliver', deliver, { resume: resumeDelivery });
  define('unpack_items', (payload,task,report)=>require('./shared').unpackTask(payload,task,report));
  // Lowest priority: queued sorts always run first, and it stops between steps for a new sort.
  // Food chest refill (1.25.0): after deliveries (1), before trash & compacting (5).
  define('stock_food_chest', (payload,task,report)=>require('../automation/food-chest').run(payload,task,report), { priority: 2 });
  define('storage_upkeep', (payload,task,report)=>require('../automation/compact').upkeep({...payload,yieldTo:sortFirst},task,report), { priority: 5 });
  define('consolidate_storage', async (payload,task,report)=>{
    const r=await require('../automation/consolidate').consolidateStorage({...payload,yieldTo:dropoffWaiting},task,report);
    // Paused for the Drop-Off chest: carry on after it (queued behind the Drop-Off tasks).
    if(r.paused&&!tasks.active('consolidate_storage').some(t=>t.status==='queued'&&t.id!==task?.id))tasks.enqueue('consolidate_storage',{resumed:true});
    return r;
  });
  define('monitor_dropoffs', async(payload,task,report)=>{
    const result=await monitorDropoffs(payload,task,report);
    cancellation.check();
    if(payload?.sortNonempty&&settings.autoSort&&!tasks.automationPaused()&&result.nonempty.length&&registry.list().some(c=>c.enabled&&c.role==='storage')&&!hold()&&!pending(['sort_dropoff','sort_dropoffs']))tasks.enqueue('sort_dropoffs',{chestIds:result.nonempty});
    return result;
  }, { priority: 0 });
  define('recover_sort', async(payload,task,report)=>{
    // A shulker box put down before a restart (compacting, unpacking) is fetched back first.
    try{await require('../automation/shulker-unpack').resume(conn.getBot(),report);}catch(e){if(e instanceof cancellation.CancelledError)throw e;log('warn','Could not finish a shulker box left from an earlier run',{error:e.message});}
    try{return await recovery.recoverAndUnload(conn.getBot(),report);}catch(e){recovery.markAttempted();throw e;}},
    { priority: 0, allowOpenWindow: true });
  // Not through prepared(): walking home and the hunger check would come first, and can need a window themselves.
  tasks.register('close_window', async () => { const bot = conn.getBot(); return hold() ? { message: 'Left to the clean-up of the unresolved transfer' } : require('../automation/leftover-window').close(bot); }, { priority: 0, allowOpenWindow: true });
  define('sort_inventory', async (payload,task,report)=>{try{const result=await selfSort.sortOwnInventory(conn.getBot(),report);if(result.remaining)throw Error(result.message);state.lastSelfSort=0;return result;}catch(e){state.lastSelfSort=Date.now();throw e;}});
}

// 1.29.14: a window left open (or an item left on the cursor) keeps the queue from starting anything,
// also what someone asks for by hand, so this runs while automatic work is paused too. An unresolved
// transfer has its own clean-up, which knows what the cursor item belongs to.
const CLEAR_EVERY_MS = 60000;
function clearLeftovers() {
  for (const lane of lanes()) {
    if (!lane.online) continue;
    asBot(lane.botId, () => {
      const leftover = require('../automation/leftover-window'), st = stateOf(lane), bot = conn.getBot();
      if (lane.busy || hold()) return leftover.forget(bot);
      if (!leftover.stuck(bot) || Date.now() - (st.lastClear || 0) < CLEAR_EVERY_MS || forLane(tasks.active('close_window'), lane).length) return;
      st.lastClear = Date.now(); enqueueFor(lane, 'close_window', {});
    });
  }
}
// Every 2 s (core scheduler), for every storage bot that is online and idle: automatic recovery,
// automatic inventory emptying, helping with a big Drop-Off sort, trash & compacting, idle eating.
// Each check runs as that bot (its hold, its inventory, its hunger).
function tick() {
  try { clearLeftovers(); } catch (e) { log('warn', 'Open window check failed', { error: e.message }); }
  if (tasks.automationPaused()) return;
  let all; try { all = lanes(); } catch (e) { log('warn', 'Storage bot check failed', { error: e.message }); return; }
  try { dropStalePinned(all); } catch (e) { log('warn', 'Stale task check failed', { error: e.message }); }
  const queued = () => tasks.active().filter(t => t.status === 'queued');
  try { sortNow(all); } catch (e) { log('warn', 'Drop-Off check failed', { error: e.message }); }
  let upkeepChecked = false;
  for (const lane of all) {
    if (!lane.online || lane.busy) continue;
    try { asBot(lane.botId, () => laneTick(lane, queued, () => { upkeepChecked = true; })); }
    catch (e) { log('warn', 'Storage bot check failed', { error: e.message, bot: lane.botId }); }
  }
  if (upkeepChecked) state.lastUpkeep = Date.now();
  // Food chest refill (1.25.0): checked every few minutes (index only), queued for any storage bot.
  try { if (all.some(l => l.online) && !hold()) require('../automation/food-chest').check(conn.getBot(), tasks); }
  catch (e) { log('warn', 'Food chest check failed', { error: e.message }); }
}
// 1.24.4 (the owner: dumpchest stayed full): a task pinned to a storage bot that went offline or can't
// start anything (open window, hiding) would wait forever, and a waiting Drop-Off sort stops new
// Drop-Off checks and sorts. After a minute such a task is dropped (its own recovery is kept); the
// work is picked up again by a bot that can do it.
const STALE_MS = 60000;
const createdAt = t => { const v = Date.parse(String(t.created_at || '').replace(' ', 'T') + 'Z'); return Number.isFinite(v) ? v : Date.now(); };
function dropStalePinned(all) {
  for (const t of tasks.active().filter(t => t.status === 'queued' && t.pin != null && t.type !== 'recover_sort')) {
    const lane = all.find(l => l.botId === t.pin);
    let stuck = !lane || !lane.online;
    if (!stuck && !lane.busy) { try { stuck = !!tasks.blocker?.(lane.botId); } catch {} }
    if (!stuck || Date.now() - createdAt(t) < STALE_MS) continue;
    const n = db.prepare("UPDATE tasks SET status='cancelled',error=?,completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'").run('Dropped: that storage bot was offline or busy with something else; another storage bot takes the work', t.id).changes;
    if (n) log('info', `Dropped task #${t.id} (${t.type}) waiting for a storage bot that can't start it; the work goes to a bot that can`);
  }
}
// Stacks waiting in Drop-Off chests (index).
function dropoffStacks() { try { return db.prepare("SELECT COUNT(*) AS n FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id WHERE c.role='dropoff' AND c.enabled=1").get().n; } catch { return 0; } }
const nonemptyDrops = () => { try { return db.prepare("SELECT DISTINCT cc.chest_id AS id FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id WHERE c.role='dropoff' AND c.enabled=1").all().map(r => r.id); } catch { return []; } };
// One more bot is worth sending to a Drop-Off sort for every 12 stacks waiting.
const STACKS_PER_SORTER = 12;
// Free slots left in the Drop-Off chests (index; 1.24.3). Nearly full: every idle storage bot helps.
function dropoffFreeSlots() { try { return db.prepare("SELECT COALESCE(SUM(COALESCE(c.slot_count,27)),0) - (SELECT COUNT(*) FROM chest_contents cc JOIN chests d ON d.id=cc.chest_id WHERE d.role='dropoff' AND d.enabled=1) AS n FROM chests c WHERE c.role='dropoff' AND c.enabled=1").get().n; } catch { return Infinity; } }
const NEARLY_FULL = 9;
// After a sort the Drop-Off is still nearly full: say why, at most every 10 minutes (1.24.3).
let fullWarnedAt = 0;
function warnIfFull() {
  try {
    const free = dropoffFreeSlots();
    if (free > NEARLY_FULL || Date.now() - fullWarnedAt < 600000) return;
    fullWarnedAt = Date.now();
    const boxes = db.prepare("SELECT COUNT(*) AS n FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id WHERE c.role='dropoff' AND c.enabled=1 AND cc.item_name LIKE '%shulker_box'").get().n;
    const waiting = require('../automation/sorting-engine').waitingForRoom?.() || [];
    const why = [boxes ? `${boxes} shulker box(es) that couldn't be unpacked or stored (mixed boxes are never stored)` : '', waiting.length ? `items no Storage chest has room for: ${waiting.slice(0, 8).join(', ')}` : ''].filter(Boolean).join('; ');
    const text = `The Drop-Off chests are nearly full after sorting (${Math.max(0, free)} free slot(s) left)${why ? `: ${why}` : ''}. Other bots can't drop items there until it is emptied.`;
    log('warn', text);
    try { const b = require('../host/bridge').get().bots; const id = b?.storageBotId?.(); if (id != null) b.notify?.(id, text, 'alert'); } catch {}
  } catch {}
}
const rescanTried = new Map();   // chest id -> earliest next automatic rescan (ms)
function laneTick(lane, queued, markUpkeep) {
  const selfSort = require('../automation/self-sort');
  const recovery = require('../automation/sort-recovery');
  const food = require('../automation/food');
  const st = stateOf(lane), bot = conn.getBot();
  const has = type => forLane(tasks.active(type), lane).length > 0;
  const idle = () => !forLane(queued(), lane).length && !tasks.busy(lane.botId);
  const storage = () => registry.list().some(c => c.enabled && c.role === 'storage');
  if (recovery.leftover?.() && !has('recover_sort')) recovery.markLeftover();
  if (Date.now() - st.lastScheduledRecovery >= 60000 && recovery.canAutoRecover() && !has('recover_sort')) {
    st.lastScheduledRecovery = Date.now(); recovery.markAttempted(); enqueueFor(lane, 'recover_sort', {});
  }
  const blocked = !!tasks.blocker(lane.botId);
  try {
    if (settings.autoEmptyInventory && !blocked && Date.now() - st.lastSelfSort >= 30000 && idle() && !hold() && storage() && selfSort.hasCargo(bot)) {
      st.lastSelfSort = Date.now(); enqueueFor(lane, 'sort_inventory', {});
    }
  } catch (e) { st.lastSelfSort = Date.now(); log('warn', 'Automatic inventory emptying check failed', { error: e.message }); }
  // A big Drop-Off sort: idle storage bots join in (each makes its own trips; one bot per chest at a time).
  try {
    if (settings.autoSort && !blocked && idle() && !hold() && storage()) {
      const sorts = tasks.active(['sort_dropoff', 'sort_dropoffs']);
      const wanted = dropoffFreeSlots() <= NEARLY_FULL ? Infinity : Math.ceil(dropoffStacks() / STACKS_PER_SORTER);
      if (sorts.some(t => t.status === 'running') && !sorts.some(t => t.status === 'queued') && sorts.length < wanted) {
        const chestIds = nonemptyDrops();
        if (chestIds.length) { enqueueFor(lane, 'sort_dropoffs', { chestIds, assist: true }); return; }
      }
    }
  } catch (e) { log('warn', 'Drop-Off help check failed', { error: e.message }); }
  // 1.26.1: Storage chests marked for a rescan (part of an unresolved transfer, a failed look
  // inside) used to stay unscanned until someone ran Sort storage chests, and every plugin
  // skips unscanned chests: 1610 of 1631 iron ingots were invisible, so crafting asked the
  // controller to gather and smelt 475 more. Idle bots now look inside them, nearest first,
  // each chest at most once per 10 minutes so an unreachable one can't loop.
  try {
    if (!blocked && idle() && !hold() && Date.now() - (st.lastRescan || 0) >= 10000) {
      st.lastRescan = Date.now();
      const queuedIds = new Set(tasks.active('scan_chest').map(t => { try { return Number(JSON.parse(t.payload).chestId); } catch { return null; } }));
      const pos = bot?.entity?.position;
      const stale = registry.list().filter(c => c.enabled && c.role === 'storage' && !c.last_scanned_at && !queuedIds.has(c.id) && Date.now() >= (rescanTried.get(c.id) || 0));
      if (stale.length && pos) {
        stale.sort((a, b) => Math.hypot(a.x - pos.x, a.y - pos.y, a.z - pos.z) - Math.hypot(b.x - pos.x, b.y - pos.y, b.z - pos.z));
        const c = stale[0]; rescanTried.set(c.id, Date.now() + 10 * 60000);
        log('info', `Looking inside ${c.detected_name || c.name} again (it was marked for a rescan; ${stale.length} waiting)`);
        enqueueFor(lane, 'scan_chest', { chestId: c.id }); return;
      }
    }
  } catch (e) { log('warn', 'Rescan check failed', { error: e.message }); }
  // Trash & compacting (storage 1.22.0): look once a minute while idle. Several storage bots each
  // take a different trash rule or item group (1.24.0).
  try {
    const active = tasks.active('storage_upkeep');
    // Another bot already on it: join sooner when work is left that nobody has taken.
    if (!blocked && Date.now() - state.lastUpkeep >= (active.length ? 15000 : 60000) && idle() && !hold()) {
      markUpkeep();
      const compact = require('../automation/compact');
      const waiting = active.filter(t => t.status === 'queued').length;
      if (!sortFirst() && (active.length ? compact.freeUnits(bot) > waiting : compact.hasWork())) { enqueueFor(lane, 'storage_upkeep', {}); return; }
    }
  } catch (e) { markUpkeep(); log('warn', 'Trash & compacting check failed', { error: e.message }); }
  // Idle eating owns a real cancellable task, rather than monopolizing the queue invisibly.
  try { if (!blocked && idle() && food.canRun(bot)) enqueueFor(lane, 'auto_eat', {}); } catch (e) { log('warn', 'Automatic food check failed', { error: e.message }); }
}

// Every DROP_OFF_SCAN_SECONDS: look at Drop-Off chests (and sort them if auto-sort is on).
// The owner (2026-12-16): the dumpchest must be checked even while the bot is busy. The check is
// queued while another task runs (once), and Drop-Off tasks have priority 0, so they run
// before every other queued task. Long tasks (trash & compacting, Sort storage chests) stop
// between steps when a Drop-Off task is waiting and carry on after it.
const DROP_TASKS = ['monitor_dropoffs','sort_dropoff','sort_dropoffs'];
function dropoffWaiting(elapsed = Infinity) { if (othersCover()) return false; return tasks.active(DROP_TASKS).some(t => t.status === 'queued' && (t.type !== 'monitor_dropoffs' || elapsed > 120000)); }
// 1.28.4: somebody just closed a Drop-Off chest (dropoff-watch.js): sort it now instead of at the
// next look (up to DROP_OFF_SCAN_SECONDS later). A running sort looks into the chest again itself.
function sortNow(all) {
  const watch = require('../storage/dropoff-watch');
  if (!settings.autoSort || !watch.waiting() || pending(DROP_TASKS) || hold() || !all.some(l => l.online)) return;
  if (!registry.list().some(c => c.enabled && c.role === 'storage')) return;
  const chestIds = watch.take();
  if (chestIds.length) tasks.enqueue('sort_dropoffs', { chestIds });
}
function dropoffMonitor() {
  if ((!settings.autoSort&&!settings.dropMonitor)||tasks.automationPaused()) return;
  const drops = registry.list().filter(c => c.enabled && c.role === "dropoff");
  if (drops.length && conn.getState().status === "online" && !pending(DROP_TASKS) && !hold()) {
    tasks.enqueue("monitor_dropoffs", {sortNonempty:settings.autoSort});
  }
}

// At startup (storage 1.23.0): mark a transfer left by the restart for cleanup, drop deliveries
// other plugins queued (they ask again), and queue the cleanup so it runs first once online.
function afterRestart() {
  const recovery = require('../automation/sort-recovery');
  // Every storage bot's journal (1.24.0): each bot cleans up its own transfer and box.
  const owners = new Set([...holds.all().map(holds.ownerId), ...holds.all('storage_shulker_pending').map(holds.ownerId)].filter(id => id != null));
  if (!owners.size && holds.get()) owners.add(myId());
  let marked = false;
  for (const id of owners) marked = asBot(id, () => recovery.markRestarted()) || marked;
  let dropped = 0;
  for (const t of tasks.active('deliver')) {
    let p = {}; try { p = JSON.parse(t.payload || '{}'); } catch {}
    if (t.status === 'queued' && p.requester) dropped += db.prepare("UPDATE tasks SET status='cancelled',error=?,completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'").run(`Dropped at restart; ${p.requester} asks again if it still needs it`, t.id).changes;
  }
  if (dropped) log('info', `Restart: dropped ${dropped} queued deliveries other plugins asked for (they ask again)`);
  const primary = (() => { try { return require('../host/bridge').get().bots?.storageBotId?.() ?? null; } catch { return null; } })();
  for (const id of owners) {
    const lane = { botId: id, primary: id == null || id === primary };
    if (forLane(tasks.active('recover_sort'), lane).length) continue;
    enqueueFor(lane, 'recover_sort', { afterRestart: true });
  }
  if (owners.size) log('info', marked ? 'A storage transfer was interrupted by the restart; it is cleaned up as soon as the storage bot is online' : 'A shulker box was left out before the restart; the storage bot fetches it once online');
}

module.exports = { fullScan, dropoffFreeSlots, lanes, forLane, LANES_ANY, EXCLUSIVE, othersCover, dropoffWaiting, registerTasks, tick, dropoffMonitor, prepared, hold, state, sortFirst, afterRestart, RESUME, resumeDelivery };
