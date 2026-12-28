// Keep-out boxes and the pathfinder rules built from them (zones 0.1.x, 2026-12-26).
// kind "keepOut" (farms): each step inside costs `cost` extra, so the pathfinder takes any
// other way first (an infinite cost made core's pathfinder give up with "No path" in the base,
// 2026-12-13), and it never breaks or places blocks there.
// kind "noEdit" (the base, 0.1.1, the owner 2026-12-26: a bot placed and broke blocks at the
// base instead of walking): walking is free, but the pathfinder never breaks or places blocks
// to get around. Jobs that place on purpose (anvil, kit boxes, bookshelves) call placeBlock
// themselves and aren't affected.
function box(z) {
  const a = z.min || z.corner1, b = z.max || z.corner2;
  if (!a || !b) return null;
  const pad = Number(z.pad) || 0;
  return {
    name: z.name || "zone",
    kind: z.kind === "noEdit" ? "noEdit" : "keepOut",
    x1: Math.min(a.x, b.x) - pad, x2: Math.max(a.x, b.x) + pad,
    y1: Math.min(a.y, b.y) - (z.below ?? 3), y2: Math.max(a.y, b.y) + (z.above ?? 6),
    z1: Math.min(a.z, b.z) - pad, z2: Math.max(a.z, b.z) + pad,
    farmId: z.farmId ?? null
  };
}
const inside = (b, p) => p && p.x >= b.x1 && p.x <= b.x2 && p.y >= b.y1 && p.y <= b.y2 && p.z >= b.z1 && p.z <= b.z2;
const KEEP_OUT = "keepOut";   // 0.1.2: no new list per step
function rules({ zones, exempt = () => false, cost = 60 }) {
  const hit = (p, kind) => { for (const b of zones()) if ((kind === null || b.kind === kind) && inside(b, p) && !exempt(b)) return b; return null; };
  return {
    step: block => (block?.position && hit(block.position, KEEP_OUT) ? cost : 0),
    edit: block => (block?.position && hit(block.position, null) ? Infinity : 0),
    active: p => hit(p, KEEP_OUT)
  };
}
module.exports = { box, inside, rules };
