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

async function scanAll(report=()=>{}) {
  const chests = registry.list().filter(c => c.enabled && c.role !== "ignore");
  if (!chests.length) throw new Error("No chests are registered yet. Use Discover & Scan Base to find nearby containers automatically.");
  const results = [];
  report({phase:"inventory",done:0,total:chests.length,scanned:0,failed:0});
  for (const chest of chests) {
    report({phase:"inventory",done:results.length,total:chests.length,scanned:results.filter(r=>r.status==="scanned").length,failed:results.filter(r=>r.status==="failed").length,stage:"Approaching container",current:chest.detected_name||chest.name});
    await require("../automation/food").checkpoint(getBotOrThrow(),{allowUnavailable:true});
    try { results.push({ ...await scanOne(chest), status: "scanned" }); }
    catch (err) {
      if(err instanceof cancellation.CancelledError)throw err;
      if(require("../host/connection").getState().status!=="online"||/No safe hotbar slot|Safe held item could not be verified|Cannot verify safe held item/.test(err.message))throw err;
      results.push({ chestId: chest.id, name: chest.name, status: "failed", error: err.message });
      log("warn", `Could not scan ${chest.name}`, { chestId: chest.id, error: err.message });
    }
    report({phase:"inventory",done:results.length,total:chests.length,scanned:results.filter(r=>r.status==="scanned").length,failed:results.filter(r=>r.status==="failed").length});
    await cancellation.sleep(require('../config/speed').profile().scanDelayMs);
  }
  const scanned=results.filter(r=>r.status==="scanned").length,failed=results.length-scanned;
  return {discovered:0,scanned,failed,complete:failed===0,results,message:`${failed?"Partial scan":"Scan complete"}: ${scanned} scanned, ${failed} failed`};
}

async function discoverAndScan(radius = settings.defaultScanRadius, report=()=>{}) {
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

  const results = [];
  const remaining = discovered.filter(c=>c.enabled && c.role!=="ignore");
  const scanTotal=remaining.length;
  const ignored=discovered.length-scanTotal;
  report({phase:"inventory",done:0,total:scanTotal,scanned:0,failed:0,skippedWaypoints:discovery.skippedWaypoints});
  for (let i = 0; remaining.length; i++) {
    await require("../automation/food").checkpoint(bot,{allowUnavailable:true});
    const current = bot.entity.position;
    remaining.sort((a, b) => {
      const da = Math.hypot(a.x - current.x, a.y - current.y, a.z - current.z);
      const db = Math.hypot(b.x - current.x, b.y - current.y, b.z - current.z);
      return da - db;
    });
    const chest = remaining.shift();
    report({phase:"inventory",done:results.length,total:scanTotal,scanned:results.filter(r=>r.status==="scanned").length,failed:results.filter(r=>r.status==="failed").length,stage:"Approaching container",current:chest.detected_name||chest.name,skippedWaypoints:discovery.skippedWaypoints});
    try {
      results.push({ ...await scanOne(chest), status: "scanned" });
    } catch (err) {
      if(err instanceof cancellation.CancelledError)throw err;
      if(require("../host/connection").getState().status!=="online"||/No safe hotbar slot|Safe held item could not be verified|Cannot verify safe held item/.test(err.message))throw err;
      results.push({ chestId: chest.id, name: chest.name, status: "failed", error: err.message });
      log("warn", `Could not scan discovered container ${chest.name}`, { chestId: chest.id, coordinates: `${chest.x},${chest.y},${chest.z}`, error: err.message });
    }
    report({phase:"inventory",done:results.length,total:scanTotal,scanned:results.filter(r=>r.status==="scanned").length,failed:results.filter(r=>r.status==="failed").length,skippedWaypoints:discovery.skippedWaypoints});
    if (remaining.length) await cancellation.sleep(require('../config/speed').profile().scanDelayMs);
  }
  const scanned = results.filter(r => r.status === "scanned").length;
  const failed = results.length - scanned;
  log("info", `Base chest scan complete: ${scanned} scanned, ${failed} failed`, { discovered: discovered.length, radius: safeRadius });
  const complete = discovery.skippedWaypoints === 0 && failed === 0;
  const message = complete
    ? `Scan finished: discovered ${discovered.length}, inventoried ${scanned}, ignored/excluded ${ignored}, failed ${failed}.`
    : `Partial scan: discovered ${discovered.length}, inventoried ${scanned}, ignored/excluded ${ignored}, failed ${failed}; ${discovery.skippedWaypoints} of ${discovery.waypointsTotal} waypoints could not be reached. See Activity Log.`;
  return { radius: safeRadius, ...discovery, complete, discovered: discovered.length, scanned, failed, ignored, results, message };
}

module.exports = { scanOne, scanAll, discoverAndScan };
