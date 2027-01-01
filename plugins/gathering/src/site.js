// One box that is being dug out, shared by all bots that work on it.
//
// The box is cut into patches a few blocks wide. Each patch goes down one layer at a time, and
// one is only dug while no patch next to it is higher. So the floor never has a step of more
// than one block, every bot can walk everywhere, and water or lava lies open from above before
// anything beside it is dug. A patch belongs to one bot, which keeps them out of each other's way.
//
// Along the walls stairs stay standing until the end, one block down for each block along. That
// way bots get in and out of a deep pit on foot.
const { Vec3 } = require("vec3");
const { keyOf } = require("./util");
const placeOf = key => { const [x, y, z] = key.split(",").map(Number); return { x, y, z }; };
const { contains, sizeOf } = require("./boxes");

const CLAIM_MS = 30000;     // a bot that wasn't heard of for this long has left its patch
const WIDE = 5;
const TRIES = 3;

function createSite(box, { bots = 1, now = Date.now, tell = () => {}, me = "" } = {}) {
  const { min, max } = box, size = sizeOf(box);
  // Enough patches for all bots, but not wider than a bot reaches from the middle.
  const wide = Math.max(2, Math.min(WIDE, Math.floor(Math.sqrt(size.x * size.z / (Math.max(1, bots) * 2)))));
  const cuts = (from, n) => { const parts = Math.max(1, Math.ceil(n / wide)); return Array.from({ length: parts }, (_, i) => [from + Math.floor(i * n / parts), from + Math.floor((i + 1) * n / parts) - 1]); };
  const xs = cuts(min.x, size.x), zs = cuts(min.z, size.z), patches = [];
  for (const [i, [x0, x1]] of xs.entries()) for (const [j, [z0, z1]] of zs.entries()) patches.push({ n: patches.length, i, j, x0, x1, z0, z1, layer: max.y, roofed: null });
  const at = (i, j) => i < 0 || j < 0 || i >= xs.length || j >= zs.length ? null : patches[i * zs.length + j];
  const patchAt = p => patches.find(q => p.x >= q.x0 && p.x <= q.x1 && p.z >= q.z0 && p.z <= q.z1) || null;

  // ---- Stairs ----
  // The blocks along the inside of the wall, in the order one walks round.
  const ring = [];
  if (size.x > 1 && size.z > 1) {
    for (let x = min.x; x < max.x; x++) ring.push([x, min.z]);
    for (let z = min.z; z < max.z; z++) ring.push([max.x, z]);
    for (let x = max.x; x > min.x; x--) ring.push([x, max.z]);
    for (let z = max.z; z > min.z; z--) ring.push([min.x, z]);
  }
  const places = new Map(ring.map(([x, z], i) => [`${x},${z}`, i]));
  let stairs = null;          // null: not decided · { from: place in the ring } · { none: true }
  const isStep = p => {
    if (!stairs || stairs.none || site.phase !== "dig" || p.y >= max.y || p.y < min.y) return false;
    const i = places.get(`${p.x},${p.z}`); return i !== undefined && (stairs.from + max.y - 1 - p.y) % ring.length === i;
  };

  const claims = new Map();   // patch number -> { bot, at }
  const failures = new Map(); // block -> how often it didn't work
  const postponed = new Set(), left = new Set(), wet = new Map();
  const stays = new Map();    // block -> why it stays
  const kinds = new Set();
  let lastWork = now(), sweeping = false, unmoved = 0, before = Infinity;
  const seen = new Set(), looks = new Map();   // patches looked over at the end, and how often a bot went to look
  // A few thousand blocks at a time, so that the other bots go on meanwhile. fn(p) returning true ends it.
  async function each(patch, isAir, inTurn, fn) {
    const wx = patch.x1 - patch.x0 + 1, wz = patch.z1 - patch.z0 + 1, all = wx * wz * size.y, p = new Vec3(0, 0, 0); let over = false;
    for (let n = 0; n < all && !over;) await inTurn(() => {
      for (let i = 0; i < 6000 && n < all && !over; i++, n++) {
        p.x = patch.x0 + n % wx; p.z = patch.z0 + Math.floor(n / wx) % wz; p.y = max.y - Math.floor(n / (wx * wz));
        if (!isAir(p)) over = fn(p.clone()) === true;
      }
    });
    return over;
  }

  const site = {
    box, patches, stays, kinds, postponed, ring, min, max,
    phase: "dig", dug: 0, filled: 0,
    building: false,          // there is something to dig, so missing steps of the stairs are put in
    inside: p => contains(box, p), patchAt, isStep,
    get stairs() { return stairs; },
    decideStairs(s) { stairs = ring.length ? s : { none: true }; },
    hasSteps: () => !!stairs && !stairs.none && size.y > 1,

    // ---- Who digs where ----
    workable(q) {
      if (q.layer < min.y) return false;
      for (let i = q.i - 1; i <= q.i + 1; i++) for (let j = q.j - 1; j <= q.j + 1; j++) { const n = at(i, j); if (n && n !== q && n.layer > q.layer) return false; }
      return true;
    },
    holder(q) { const c = claims.get(q.n); if (!c) return null; if (now() - c.at > CLAIM_MS) { claims.delete(q.n); return null; } return c.bot; },
    claim(q, bot, quiet = false) {
      for (const [n, c] of claims) if (c.bot === bot && n !== q.n) claims.delete(n);
      const c = claims.get(q.n), news = !c || c.bot !== bot || now() - (c.told || 0) > CLAIM_MS / 3;
      claims.set(q.n, { bot, at: now(), told: news ? now() : c.told });
      if (news && !quiet) tell({ box: box.id, by: me, patch: q.n, of: patches.length, bot });
    },
    release(bot) { for (const [n, c] of claims) if (c.bot === bot) claims.delete(n); },
    // A bot in another thread took this patch.
    heard: m => { if (m.of === patches.length && patches[m.patch] && !(site.holder(patches[m.patch]) && claims.get(m.patch).bot < m.bot)) site.claim(patches[m.patch], m.bot, true); },
    claims,

    // ---- What went well and what didn't ----
    worked(what, p) { lastWork = now(); failures.delete(keyOf(p)); stays.delete(keyOf(p)); if (what === "dug") site.dug++; else site.filled++;
      // With this one gone, others close by may be within reach after all.
      for (const k of postponed) { const q = placeOf(k); if (Math.abs(q.x - p.x) <= 2 && Math.abs(q.y - p.y) <= 2 && Math.abs(q.z - p.z) <= 2) postponed.delete(k); }
    },
    idleFor: () => now() - lastWork,
    touch() { lastWork = now(); },
    failed(p) { const k = keyOf(p), n = (failures.get(k) || 0) + 1; failures.set(k, n); if (n >= TRIES) { failures.delete(k); postponed.add(k); return true; } return false; },
    tries: p => failures.get(keyOf(p)) || 0,
    // Water or lava that can't be filled: what is beside it stays, too.
    leave: p => left.add(keyOf(p)), isLeft: p => left.has(keyOf(p)),
    // How long this place has been wet, so that a last trickle can run dry by itself.
    wetFor(p) { const k = keyOf(p); if (!wet.has(k)) { if (wet.size > 20000) wet.clear(); wet.set(k, now()); } return now() - wet.get(k); },
    dry: p => wet.delete(keyOf(p)),

    // ---- Is it finished? ----
    dugDown: () => patches.every(q => q.layer < min.y),
    // Before the first block: is there more to do than stairs? Stops at the first thing found.
    async scan({ judge, isAir, inTurn }) {
      if (sweeping) return "busy";
      sweeping = true;
      try { for (const q of patches) if (await each(q, isAir, inTurn, p => { const v = judge(p); return !!v && v.act !== "stay"; })) return site.building = true; return false; }
      finally { sweeping = false; }
    },
    // Looks over the whole box once more. judge(p) says what is to be done at a place, or why it
    // stays. Patches where something turned up are worked on again. { unseen }: a patch that isn't loaded.
    async sweep({ judge, isAir, inTurn }) {
      if (sweeping) return "busy";
      sweeping = true;
      try {
        const again = new Map(); let todo = 0, unseen = null;
        const open = new Set(patches.filter(q => !seen.has(q))); for (const k of stays.keys()) if (open.has(patchAt(placeOf(k)))) stays.delete(k);
        for (const q of open) {
          let far = false, found = 0;
          const more = p => { found++; again.set(q, Math.max(again.get(q) ?? -Infinity, p.y)); };
          await each(q, isAir, inTurn, p => {
            const v = judge(p); if (!v) return;
            if (v.act === "far") far = true; else if (v.act !== "stay") more(p); else { stays.set(keyOf(p), v); if (v.why === "reach") more(p); }
          });
          todo += found;
          if (far && (looks.get(q) || 0) < 3) unseen ||= q; else if (!found) seen.add(q);
        }
        if (todo) {
          // What couldn't be reached from above is tried again from below. Once that changes nothing any more, it stays.
          unmoved = todo < before ? 0 : unmoved + 1; before = todo;
          if (unmoved < 2) {
            postponed.clear(); failures.clear(); seen.clear();
            for (const [q, y] of again) q.layer = Math.max(q.layer, y);
            lastWork = now();
            return "again";
          }
        }
        return unseen ? { unseen } : todo ? "stuck" : "clear";
      } finally { sweeping = false; }
    },
    looked(q) { looks.set(q, (looks.get(q) || 0) + 1); lastWork = now(); },
    // Everything else is out: now the stairs, from the top down, by one bot.
    takeStairs(keep = false) { site.phase = "stairs"; if (!keep) claims.clear(); postponed.clear(); failures.clear(); seen.clear(); unmoved = 0; before = Infinity; lastWork = now(); },
    finish() { site.phase = "done"; },
    percent() { let open = 0; for (const q of patches) open += (max.y - Math.max(min.y - 1, q.layer)) * (q.x1 - q.x0 + 1) * (q.z1 - q.z0 + 1); return site.phase === "dig" ? Math.min(99, Math.floor(100 * open / (size.x * size.y * size.z))) : site.phase === "done" ? 100 : 99; },
    report() {
      const by = {}; for (const { why, name } of stays.values()) { const k = name ? `${why}:${name}` : why; by[k] = (by[k] || 0) + 1; }
      return { percent: site.percent(), phase: site.phase, stays: by };
    }
  };
  return site;
}
module.exports = { createSite, CLAIM_MS };
