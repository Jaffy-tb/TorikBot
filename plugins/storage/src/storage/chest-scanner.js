const cancellation=require('../host/cancellation');
const registry = require("./chest-registry");
const index = require("./inventory-index");
const { scanChest, discoverContainers } = require("../bot/chest-interaction");
const { log } = require("../host/logger");
const settings = require("../config/settings");

function getBotOrThrow() {
  const bot = require("../host/connection").getBot();
  if (!bot || !bot.entity || !bot.pathfinder) throw new Error("Bot is not online in the Minecraft world. Start the bot and wait until it has spawned.");
  return bot;
}

async function scanOne(chest) {
  cancellation.check();
  if (!chest) throw new Error("Chest is not registered.");
  if (chest.role === "ignore" || !chest.enabled) throw new Error("Chest is ignored or excluded; restore its role before scanning.");
  const bot = getBotOrThrow();
  const { items, detectedName, slotCount } = await scanChest(bot, chest);
  cancellation.check();
  if(require("../host/connection").getBot()!==bot)throw Error("Bot disconnected during chest scan");
  const db = require("../host/database");
  const updated = db.transaction(() => {
    const row = registry.recordDetectedName(chest.id, detectedName);
    index.replaceChestContents(chest.id, items);
    registry.updateScan(chest.id, slotCount);
    return row;
  })();
  chest = { ...chest, ...updated, name: updated.detected_name || updated.name };
  log("info", `Scanned ${chest.name}`, { chestId: chest.id, stacks: items.length, itemCount: items.reduce((n, item) => n + item.count, 0) });
  return { chestId: chest.id, name: chest.name, detectedName: updated.detected_name, role: updated.role, stacks: items.length, items: items.reduce((n, item) => n + item.count, 0) };
}

// 1.29.18: a scan of a big storage takes a while (some 25 chests a minute), and what is put into the
// Drop-Off chests meanwhile counts nowhere until it is sorted. So a scan stops between two chests when a
// sort waits (stop, plugin/tasks.js) and goes on with the rest after it.
const LEG_MS = 10000;   // so much gets done at least before it stops again
const online = () => require("../host/connection").getState().status === "online";
const fatal = err => err instanceof cancellation.CancelledError || !online() || /No safe hotbar slot|Safe held item could not be verified|Cannot verify safe held item/.test(err.message);
// Takes the chest nearest to the bot out of the list; one that didn't open a moment ago comes last: the
// scan isn't held up by it, and it gets its try all the same.
function takeNearest(list, bot) {
  const shut = require("./shut-chests"), p = bot.entity.position, far = c => { const d = p ? Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z) : 0; return (Number.isFinite(d) ? d : 0) + (shut.resting(c) ? 1e9 : 0); };
  let best = 0, at = Infinity; list.forEach((c, i) => { const d = far(c); if (d < at) { at = d; best = i; } });
  return list.splice(best, 1)[0];
}

// payload: {} every chest; { onlyNew } those nobody has looked into yet; { chestIds, scanned, failed } the rest of
// a scan that stopped for a sort. Chests that are entered while it runs are read too.
async function scanAll(report=()=>{}, { payload = {}, stop = () => false } = {}) {
  const shut = require("./shut-chests"), onlyNew = payload?.onlyNew === true, rest = Array.isArray(payload?.chestIds) ? new Set(payload.chestIds.map(Number)) : null;
  const usable = c => c.enabled && c.role !== "ignore", unread = c => usable(c) && !c.last_scanned_at && !shut.resting(c);
  const failed = Array.isArray(payload?.failed) ? [...payload.failed] : [], known = new Set(failed.map(f => f.chestId)), results = [];
  let scanned = Number(payload?.scanned) || 0;
  const all = registry.list(), todo = all.filter(c => !known.has(c.id) && (rest ? usable(c) && rest.has(c.id) || unread(c) : onlyNew ? unread(c) : usable(c)));
  if (!todo.length && !rest) {
    if (onlyNew) return { discovered: 0, scanned: 0, failed: 0, complete: true, results, message: "No new chests to look into" };
    throw new Error("No chests are registered yet. Use Discover & Scan Base to find nearby containers automatically.");
  }
  for (const c of rest || onlyNew ? todo : all) known.add(c.id);
  const started = Date.now(), tell = more => report({phase:"inventory",done:scanned+failed.length,total:scanned+failed.length+todo.length+(more?.current?1:0),scanned,failed:failed.length,...more});
  tell();
  while (todo.length) {
    const ran = Date.now() - started;
    if (results.length && ran >= LEG_MS && stop(ran)) {
      const next = { ...(onlyNew ? { onlyNew } : {}), chestIds: todo.map(c => c.id), scanned, failed };
      return { discovered: 0, scanned, failed: failed.length, complete: false, paused: true, next, results, message: `Paused for the Drop-Off chests: ${scanned} scanned, ${failed.length} failed, ${todo.length} to go` };
    }
    const chest = takeNearest(todo, getBotOrThrow());
    tell({stage:"Approaching container",current:chest.detected_name||chest.name});
    await require("../automation/food").checkpoint(getBotOrThrow(),{allowUnavailable:true});
    try { results.push({ ...await scanOne(chest), status: "scanned" }); scanned++; }
    catch (err) {
      if (fatal(err)) throw err;
      results.push({ chestId: chest.id, name: chest.name, status: "failed", error: err.message }); failed.push({ chestId: chest.id, name: chest.name });
      log("warn", `Could not scan ${chest.name}`, { chestId: chest.id, error: err.message });
    }
    for (const c of registry.list()) if (!known.has(c.id) && unread(c)) { known.add(c.id); todo.push(c); }
    tell();
    await cancellation.sleep(require('../config/speed').profile().scanDelayMs);
  }
  return {discovered:0,scanned,failed:failed.length,complete:failed.length===0,results,message:`${failed.length?"Partial scan":"Scan complete"}: ${scanned} scanned, ${failed.length} failed${namesOf(failed)}`};
}

// Which chests didn't open, for the message.
function namesOf(failed){const l=failed.map(r=>`${r.name||"a chest"} (#${r.chestId})`);return l.length?`: ${l.slice(0,5).join(", ")}${l.length>5?` and ${l.length-5} more`:""}`:"";}

async function discoverAndScan(radius = settings.defaultScanRadius, report=()=>{}, { stop = () => false } = {}) {
  const bot = getBotOrThrow();
  const safeRadius = Math.max(8, Math.min(128, Math.floor(Number(radius) || settings.defaultScanRadius)));
  report({phase:"discovery",stage:"Checking position and loaded terrain",done:0,total:null,found:0,failed:0});
  await require("../host/navigation").ready(bot);
  const origin = bot.entity.position.floored();
  log("info", `Starting base chest discovery around ${origin.x},${origin.y},${origin.z}`, { radius: safeRadius });

  report({phase:"discovery",done:0,total:null,found:0,failed:0});
  const discovered=[];
  const discovery = await discoverContainers(bot, { origin, radius: safeRadius, step: 16, onFound:async positions=>{
    for(let i=0;i<positions.length;i+=100){
      cancellation.check();
      const group=positions.slice(i,i+100);
      discovered.push(...require("../host/database").transaction(()=>group.map(position=>registry.addDiscovered({name:`Auto ${position.name} ${position.x},${position.y},${position.z}`,x:position.x,y:position.y,z:position.z,halves:position.halves||[]})))());
      cancellation.activity("Registering newly discovered containers",{registered:discovered.length});
      await cancellation.sleep(1);
    }
  }, onProgress: progress => {
    report({phase:"discovery",stage:progress.stage||"Inspecting loaded blocks",done:progress.visited,total:progress.total,found:progress.found,registered:discovered.length,failed:progress.skippedWaypoints,current:progress.waypoint?`${progress.waypoint.x}, ${progress.waypoint.z}`:undefined});
    if(progress.stage!=="Waypoint checked")return;
    log("info", `Chest sweep ${progress.visited}/${progress.total}: bot at ${progress.position.x.toFixed(1)},${progress.position.y.toFixed(1)},${progress.position.z.toFixed(1)}; ${progress.found} containers found`, progress);
  }});
  const positions = discovery.containers;

  if (!positions.length) {
    report({phase:"inventory",done:0,total:0,scanned:0,failed:0,skippedWaypoints:discovery.skippedWaypoints});
    log("warn", "Base discovery finished without finding any containers", { radius: safeRadius, ...discovery });
    return { radius: safeRadius, ...discovery, discovered: 0, scanned: 0, failed: 0, message: "No chests, barrels, or shulker boxes were found in the loaded scan area. Check the Activity Log for skipped waypoints, then try moving the bot closer to the base or increasing the radius." };
  }

  log("info", `Discovered ${discovered.length} containers; beginning inventory scan`, { radius: safeRadius });

  const results = [], started = Date.now();
  let next = null;
  const remaining = discovered.filter(c=>c.enabled && c.role!=="ignore");
  const scanTotal=remaining.length;
  const ignored=discovered.length-scanTotal;
  report({phase:"inventory",done:0,total:scanTotal,scanned:0,failed:0,skippedWaypoints:discovery.skippedWaypoints});
  while (remaining.length) {
    // The rest is read by a scan of its own, after the sort that waits (scanAll).
    const ran = Date.now() - started;
    if (results.length && ran >= LEG_MS && stop(ran)) { next = { chestIds: remaining.map(c => c.id), scanned: results.filter(r => r.status === "scanned").length, failed: results.filter(r => r.status === "failed").map(r => ({ chestId: r.chestId, name: r.name })) }; break; }
    await require("../automation/food").checkpoint(bot,{allowUnavailable:true});
    const chest = takeNearest(remaining, bot);
    report({phase:"inventory",done:results.length,total:scanTotal,scanned:results.filter(r=>r.status==="scanned").length,failed:results.filter(r=>r.status==="failed").length,stage:"Approaching container",current:chest.detected_name||chest.name,skippedWaypoints:discovery.skippedWaypoints});
    try {
      results.push({ ...await scanOne(chest), status: "scanned" });
    } catch (err) {
      if (fatal(err)) throw err;
      results.push({ chestId: chest.id, name: chest.name, status: "failed", error: err.message });
      log("warn", `Could not scan discovered container ${chest.name}`, { chestId: chest.id, coordinates: `${chest.x},${chest.y},${chest.z}`, error: err.message });
    }
    report({phase:"inventory",done:results.length,total:scanTotal,scanned:results.filter(r=>r.status==="scanned").length,failed:results.filter(r=>r.status==="failed").length,skippedWaypoints:discovery.skippedWaypoints});
    if (remaining.length) await cancellation.sleep(require('../config/speed').profile().scanDelayMs);
  }
  const scanned = results.filter(r => r.status === "scanned").length;
  const failed = results.length - scanned;
  if (next) return { radius: safeRadius, ...discovery, complete: false, paused: true, next, discovered: discovered.length, scanned, failed, ignored, results, message: `Discovered ${discovered.length}, inventoried ${scanned} so far, failed ${failed}. The Drop-Off chests are sorted first, then the other ${remaining.length} are read.` };
  log("info", `Base chest scan complete: ${scanned} scanned, ${failed} failed`, { discovered: discovered.length, radius: safeRadius });
  const complete = discovery.skippedWaypoints === 0 && failed === 0;
  const message = complete
    ? `Scan finished: discovered ${discovered.length}, inventoried ${scanned}, ignored/excluded ${ignored}, failed ${failed}.`
    : `Partial scan: discovered ${discovered.length}, inventoried ${scanned}, ignored/excluded ${ignored}, failed ${failed}; ${discovery.skippedWaypoints} of ${discovery.waypointsTotal} waypoints could not be reached. See Activity Log.`;
  return { radius: safeRadius, ...discovery, complete, discovered: discovered.length, scanned, failed, ignored, results, message };
}

module.exports = { scanOne, scanAll, discoverAndScan, LEG_MS };
