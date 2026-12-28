const { goals } = require("../host/pathfinder");

function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
const CONTAINER_PATTERN = /^(chest|trapped_chest|barrel|(?:[a-z_]+_)?shulker_box)$/;
const {storageMinY} = require("../config/settings");
const { navigate } = require("../host/navigation");
const cancel=require("../host/cancellation");

const access=require('./chest-access');
const openChest=access.open;
const canonicalChestPosition=access.canonical;

async function discoverContainers(bot, { origin, radius, step = 16, onProgress = () => {}, onFound = async () => {} }) {
  // Mineflayer can only inspect blocks in chunks that the server has sent to it.
  // Therefore discovery is an actual walking sweep, not a single block lookup.
  // Nearby goals allow a walkable position within three blocks of each waypoint.
  const offsets = new Set([0]);
  for (let n = -radius; n <= radius; n += step) offsets.add(n);
  offsets.add(-radius);
  offsets.add(radius);
  const orderedOffsets = [...offsets].sort((a, b) => a - b);

  const waypoints = [];
  orderedOffsets.forEach((dz, row) => {
    const rowOffsets = row % 2 ? [...orderedOffsets].reverse() : orderedOffsets;
    for (const dx of rowOffsets) {
      // Only visit waypoints near the requested circular search boundary.
      if (Math.hypot(dx, dz) <= radius + step * 0.75) {
        waypoints.push({ x: Math.floor(origin.x + dx), z: Math.floor(origin.z + dz) });
      }
    }
  });

  const found = new Map();
  let skippedWaypoints = 0;
  let navigationFailures = 0;
  const scanDistance = Math.max(48, step * 2);

  const matchingIds=Object.values(bot.registry?.blocksByName||{}).filter(b=>CONTAINER_PATTERN.test(b.name)).map(b=>b.id);
  const pendingWaypoints = waypoints.slice();
  onProgress({stage:"Checking hunger and position",visited:0,total:waypoints.length,found:0,skippedWaypoints:0});
  for (let i = 0; pendingWaypoints.length; i++) {
    await require("../automation/food").checkpoint(bot,{allowUnavailable:true});
    // Always choose the nearest unvisited waypoint. This starts beside the bot
    // and keeps each leg short so the server can stream the next chunks in time.
    const currentPosition = bot.entity.position;
    pendingWaypoints.sort((a, b) =>
      Math.hypot(a.x - currentPosition.x, a.z - currentPosition.z) -
      Math.hypot(b.x - currentPosition.x, b.z - currentPosition.z)
    );
    const point = pendingWaypoints.shift();
    const before = bot.entity.position.clone();
    onProgress({stage:"Walking to waypoint",visited:i,total:waypoints.length,found:found.size,skippedWaypoints,waypoint:point});
    try {
      const goal = new goals.GoalNearXZ(point.x, point.z, 3);
      if (Math.hypot(before.x - point.x, before.z - point.z) > 4) {
        logNavigation(bot, `Walking to chest-search waypoint ${i + 1}/${waypoints.length}`, point);
        await navigate(bot, goal,{attempts:1,description:`Discovery waypoint ${i+1}/${waypoints.length} (${point.x}, ${point.z})`});
      }
    } catch (err) {
      if(err instanceof require("../host/cancellation").CancelledError)throw err;
      skippedWaypoints++;
      navigationFailures++;
      logNavigation(bot, `Could not reach chest-search waypoint ${i + 1}/${waypoints.length}: ${err.message}`, point, "warn");
    }

    if (require("../host/connection").getBot() !== bot) throw new Error("Bot disconnected during discovery");
    // Let the client receive nearby chunk/block updates after arriving.
    await cancel.sleep(350);
    onProgress({stage:"Searching loaded blocks",visited:i,total:waypoints.length,found:found.size,skippedWaypoints,waypoint:point});
    await cancel.sleep(1);
    const current = bot.entity.position;
    const matches = bot.findBlocks({
      matching: matchingIds.length ? matchingIds : block => !!block && CONTAINER_PATTERN.test(block.name),
      maxDistance: scanDistance,
      count: 10000
    });

    const newlyFound=[];
    for (const position of matches) {
      // Radius is horizontal from the position where the user started the scan.
      // This prevents the larger local chunk lookup from registering outside blocks.
      if (position.y < storageMinY) continue;
      const dx = position.x - origin.x;
      const dz = position.z - origin.z;
      if (Math.hypot(dx, dz) > radius + 0.001) continue;
      const canonical = canonicalChestPosition(bot, position);
      const block = bot.blockAt(canonical);
      if (!block) continue;
      const key = `${canonical.x},${canonical.y},${canonical.z}`;
      if (!found.has(key)) {const entry={x:canonical.x,y:canonical.y,z:canonical.z,name:block.name,halves:access.halves(bot,canonical).map(b=>({x:b.position.x,y:b.position.y,z:b.position.z}))};found.set(key,entry);newlyFound.push(entry);}
    }

    await onFound(newlyFound);
    onProgress({
      stage:"Waypoint checked",
      visited: i + 1,
      total: waypoints.length,
      found: found.size,
      skippedWaypoints,
      navigationFailures,
      position: { x: current.x, y: current.y, z: current.z },
      waypoint: point
    });
  }

  if (navigationFailures === waypoints.length) {
    throw new Error(`The bot could not reach any of the ${waypoints.length} search waypoints. Check pathfinding, terrain access, and server movement restrictions.`);
  }
  return {
    containers: [...found.values()].sort((a,b) => a.x - b.x || a.y - b.y || a.z - b.z),
    waypointsVisited: waypoints.length,
    waypointsTotal: waypoints.length,
    skippedWaypoints,
    navigationFailures
  };
}

function logNavigation(bot, message, point, level = "info") {
  const { log } = require("../host/logger");
  log(level, message, {
    waypoint: point,
    botPosition: bot.entity?.position ? {
      x: Number(bot.entity.position.x.toFixed(1)),
      y: Number(bot.entity.position.y.toFixed(1)),
      z: Number(bot.entity.position.z.toFixed(1))
    } : null
  });
}

async function scanChest(bot, chest) {
  const container = await openChest(bot, chest);
  try {
    cancel.activity("Reading container contents");
    await cancel.sleep(250);
    return { items: container.containerItems(), detectedName: require("../storage/chest-name").readChestName(container.title), slotCount: container.inventoryStart };
  } finally {
    cancel.activity("Closing container");
    if(require("../host/connection").getBot()===bot) await cancel.network(()=>container.close(),5000,"Container close timed out",bot);
  }
}
module.exports = { openChest, scanChest, discoverContainers, wait };
