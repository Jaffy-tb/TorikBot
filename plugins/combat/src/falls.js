// How far the bot is falling, and NoFall: movement packets that say "on the ground", or a
// water bucket poured just before landing.
const { Vec3 } = require("vec3");
const MOVES = new Set(["position", "position_look", "look", "flying"]);
const FALLING = -0.5, PACKET_FROM = 2, LOOK_DOWN = 12;
const POUR_FROM = 2.8;   // the hand reaches 4.5 blocks from the eyes, which are 1.62 above the feet

module.exports = function createFalls(guard) {
  const { bot } = guard;
  let peak = null, unwrap = null, claim = false, bucket = null, warned = 0;
  const self = { label: "NoFall", saved: 0, on: o => o.noFall || (o.autoTotem && o.totemMode === "smart"), run, stop, distance: () => peak === null || !bot.entity ? 0 : Math.max(0, peak - bot.entity.position.y) };

  // Movement packets are touched only while NoFall is in force.
  function wrap() {
    if (unwrap || !bot._client?.write) return;
    const client = bot._client, own = Object.hasOwn(client, "write"), write = client.write;
    let live = true;
    const patched = function (name, data, ...rest) {
      if (live && claim && data && MOVES.has(name)) data = { ...data, onGround: true, ...(data.flags && typeof data.flags === "object" ? { flags: { ...data.flags, onGround: true } } : {}) };
      return write.call(this, name, data, ...rest);
    };
    client.write = patched;
    unwrap = () => { live = false; if (client.write === patched) { if (own) client.write = write; else delete client.write; } unwrap = null; };
  }
  function run(o) {
    const me = bot.entity, y = me.position.y;
    const landed = me.onGround || me.isInWater || me.isInLava || me.elytraFlying, flying = !!guard.options.flight;   // open wings are no fall, and "on the ground" would shut them
    const fell = self.distance();
    if (landed || flying || peak === null) {
      if (landed && !flying && o.noFall && fell >= o.noFallMinDistance) self.saved++;
      peak = y;
    } else if (y > peak) peak = y;
    if (!o.noFall) { unwrap?.(); claim = false; return 1; }
    const falling = !landed && me.velocity.y < FALLING;
    if (o.noFallMode === "bucket") { unwrap?.(); claim = false; }
    else { wrap(); claim = flying ? !guard.flight.dipping() : falling && fell >= PACKET_FROM; }
    if (o.noFallMode !== "packet" && !flying) water(o, falling, landed);
    return 1;
  }

  // Blocks of air under the feet, or null when there is no solid ground close by.
  function groundBelow() {
    const p = bot.entity.position;
    for (let d = 0; d <= LOOK_DOWN; d++) {
      const b = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) - d, Math.floor(p.z)));
      if (!b) return null;
      if (/water/.test(b.name)) return null;
      if (b.boundingBox === "block") return p.y - (b.position.y + 1);
    }
    return null;
  }
  const carried = name => guard.hands.carried().find(i => i.name === name);
  function water(o, falling, landed) {
    if (bucket?.poured) {
      if (landed && !bucket.busy && Date.now() - bucket.poured >= 150) scoop();
      return;
    }
    if (landed) { if (bucket && !bucket.busy) { guard.hands.exclusive(() => guard.hands.back(bucket.before)).catch(() => {}); bucket = null; } return; }
    if (!falling) return;
    const gap = groundBelow(); if (gap === null) return;
    const total = self.distance() + gap;
    if (total < o.noFallMinDistance) return;
    if (!bucket) {
      // In the hand before the ground is close: the last blocks take only a tick or two.
      const item = !guard.hands.busy && !/nether/.test(String(bot.game?.dimension)) && carried("water_bucket");
      if (!item) return;
      const b = bucket = { busy: true, ready: false, before: bot.quickBarSlot };
      guard.hands.exclusive(() => guard.hands.hold(item)).then(() => { b.ready = true; }, e => { bucketFailed(e); if (bucket === b) bucket = null; }).finally(() => { b.busy = false; });
      return;
    }
    if (!bucket.ready || gap > POUR_FROM || bot.heldItem?.name !== "water_bucket") return;
    bot.look(bot.entity.yaw, -Math.PI / 2, true);
    bot.activateItem();
    bucket.poured = Date.now();
    guard.log("info", `NoFall: poured water to land safely from ${Math.round(total)} blocks`);
  }
  function scoop() {
    const b = bucket; b.busy = true;
    guard.hands.exclusive(async () => {
      try {
        const id = bot.registry?.blocksByName?.water?.id;
        const spot = id === undefined ? null : bot.findBlocks({ matching: x => x.type === id && (x.metadata ?? 0) === 0, maxDistance: 4, count: 1 })[0];
        const empty = carried("bucket");
        if (spot && empty && !bot.currentWindow) { await guard.hands.hold(empty); await bot.lookAt(spot.offset(0.5, 0.5, 0.5), true); bot.activateItem(); }
      } finally { await guard.hands.back(b.before); }
    }).catch(bucketFailed).finally(() => { if (bucket === b) bucket = null; });
  }
  function bucketFailed(e) { if (Date.now() - warned > 60000) { warned = Date.now(); guard.log("warn", `NoFall: bucket failed: ${e.message}`); } }
  function stop() { unwrap?.(); claim = false; peak = null; bucket = null; }
  return self;
};
