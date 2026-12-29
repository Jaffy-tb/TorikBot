// Places a build must stay out of: every farm set on the Farming page, and the boxes of the Zones
// plugin (areas bots walk around, and areas where nothing may be dug or placed). Bots dig and place
// themselves here, so the Zones plugin's walking rules alone wouldn't stop them. Read from the saved
// settings, so farms count with or without the Zones plugin.
const MARGIN = 5;   // helper blocks go up to this far around a build
function areas(db) {
  const get = k => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value || "null"); } catch { return null; } };
  const c = { enabled: true, pad: 2, list: [], ...(get("zones_config") || {}) }, out = [], add = (z, kind, pad, below, above) => {
    const a = z.min || z.corner1, b = z.max || z.corner2; if (!a || !b) return;
    out.push({ name: z.name || "an area", kind, x1: Math.min(a.x, b.x) - pad, x2: Math.max(a.x, b.x) + pad, y1: Math.min(a.y, b.y) - below, y2: Math.max(a.y, b.y) + above, z1: Math.min(a.z, b.z) - pad, z2: Math.max(a.z, b.z) + pad });
  };
  for (const f of get("farming_farms")?.list || []) add(f, "keepOut", Number(c.pad) || 0, 3, 6);
  if (c.enabled) for (const z of c.list || []) add(z, z.kind === "noEdit" ? "noEdit" : "keepOut", Number(z.pad) || 0, z.below ?? 3, z.above ?? 6);
  return out;
}
// The areas a build reaches into. lights: only torches in a place that stands already, asked for on
// purpose, so an area that only forbids digging and helper blocks is fine.
function overlaps(list, box, lights = false) {
  const m = lights ? 0 : MARGIN;
  return list.filter(a => !(lights && a.kind === "noEdit") && a.x1 <= box.x2 + m && a.x2 >= box.x1 - m && a.y1 <= box.y2 + m && a.y2 >= box.y1 - m && a.z1 <= box.z2 + m && a.z2 >= box.z1 - m);
}
module.exports = { areas, overlaps, MARGIN };
