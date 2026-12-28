// Fence posts (and walls) with a carpet on top are a way over a fence and out of a pit pen:
// a player jumps onto the carpet's edge (1.06 blocks up), and steps from there onto the post
// (1.5). Mobs don't. The pathfinder rules every fence out because it is 1.5 high, so it never
// found this way out (the owner, 2026-12-27: a pen can be a 2-block drop with such a post in a corner).
// Here a post with a carpet counts as a floor as high as its carpet.
//
// 1.0.1: only for bots near a pen. The rule sat on every route of every bot, gatherers thousands
// of blocks away too, and its extra step on every block the route planner looks at was 3.6% of all
// busy time in the 12-27 11:27 profile. It is decided each time a plugin gives the pathfinder its
// rules for a walk (each walk does): near a pen they get the rule, elsewhere their own getBlock.
const TOP = 1.0625, RANGE = 160;
function allowPosts(m) {
  if (!m || typeof m.getBlock !== "function" || !m.fences || !m.carpets) return m;
  let p = m.__torikPosts;
  if (!p) {
    const own = Object.prototype.hasOwnProperty.call(m, "getBlock") ? m.getBlock : null;
    const plain = m.getBlock;
    // 1.0.2: through the rules object it is called on (this), not always m. The core copies a bot's
    // rules for its walk-back checks (open.js wayBack and reachableFirst, Object.assign onto a new
    // object), and the copy kept this getBlock: bound to m, which wasn't searching, every block the
    // copy's search looked at skipped the route cache and was built in full. That was 4.8% of all
    // busy time in the 12-27 14:48 profile, for the bots near a pen (the whole base).
    const withPosts = function withPosts(pos, dx, dy, dz) {
      const self = this && typeof this === "object" && this.fences && this.carpets ? this : m;
      const b = plain.call(self, pos, dx, dy, dz);
      if (b.type != null && self.fences.has(b.type) && !self.openable?.has(b.type) && self.carpets.has(plain.call(self, pos, dx, dy + 1, dz).type)) { b.physical = true; b.height = pos.y + dy + TOP; }
      return b;
    };
    p = m.__torikPosts = { own, plain, withPosts };
  }
  // Someone else's getBlock on top: leave it as it is.
  if (m.getBlock === p.plain) m.getBlock = p.withPosts;
  return m;
}
function withoutPosts(m) {
  const p = m && m.__torikPosts;
  if (!p || m.getBlock !== p.withPosts) return m;
  if (p.own) m.getBlock = p.own; else delete m.getBlock;
  return m;
}
// Is the position within RANGE blocks (across) of the middle of a pen?
function nearPen(pens, pos, range = RANGE) {
  if (!pos) return true;
  for (const pen of pens || []) {
    const a = pen && pen.corner1, b = pen && pen.corner2;
    if (!a || !b) continue;
    if (Math.abs(pos.x - (a.x + b.x) / 2) <= range && Math.abs(pos.z - (a.z + b.z) / 2) <= range) return true;
  }
  return false;
}
// Plugins make their own Movements, so it goes onto each one the pathfinder is given while
// near() says yes (no near(): always, as in 1.0.0).
function attach(bot, near = () => true) {
  const pf = bot.pathfinder;
  if (!pf || pf.__torikPostsWrapped) return !!pf;
  const set = pf.setMovements.bind(pf);
  const judge = m => { let on = true; try { on = near() !== false; } catch {} return on ? allowPosts(m) : withoutPosts(m); };
  pf.setMovements = m => set(judge(m));
  pf.__torikPostsWrapped = true;
  judge(pf.movements);
  return true;
}
module.exports = { allowPosts, withoutPosts, nearPen, attach, RANGE };
