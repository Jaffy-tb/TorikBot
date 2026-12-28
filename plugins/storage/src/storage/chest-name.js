// Window titles can arrive as plain strings, JSON chat components, or network NBT.
const defaults = new Set(['chest','large chest','double chest','trapped chest','barrel','shulker box','container.chest','container.chestdouble','container.barrel','container.shulkerbox','container.trapped_chest']);
function flatten(value, depth = 0) {
  if (depth > 20 || value == null) return undefined;
  if (typeof value === 'string') {
    const s = value.trim();
    if (/^[{[\"]/.test(s)) {
      try { return flatten(JSON.parse(s), depth + 1); } catch { /* literal name */ }
    }
    return value;
  }
  if (Array.isArray(value)) {
    const parts = value.map(v => flatten(v, depth + 1));
    return parts.some(v => v === undefined) ? undefined : parts.join('');
  }
  if (typeof value !== 'object') return undefined;
  if (['compound','string','list'].includes(value.type) && 'value' in value) {
    const inner = value.value;
    if (value.type === 'list' && inner && !Array.isArray(inner) && Array.isArray(inner.value)) {
      return flatten(inner.value, depth + 1);
    }
    return flatten(inner, depth + 1);
  }
  let base;
  if ('text' in value) base = flatten(value.text, depth + 1);
  else if ('translate' in value) base = flatten(value.translate, depth + 1);
  else if ('extra' in value) base = '';
  else return undefined;
  if (base === undefined) return undefined;
  if ('extra' in value) {
    const extra = flatten(value.extra, depth + 1);
    if (extra === undefined) return undefined;
    base += extra;
  }
  return base;
}
// undefined = unreadable (preserve previous name), null = default/unnamed.
function readChestName(title) {
  const raw = flatten(title);
  if (raw === undefined) return undefined;
  const clean = raw.replace(/§[0-9a-fk-or]/gi,'').trim();
  if (!clean || defaults.has(clean.toLowerCase())) return null;
  return clean;
}
function namedRole(name) {
  const s = String(name || '').toLowerCase().trim().replace(/[-_]+/g,' ').replace(/\s+/g,' ');
  if (/^(?:dump|drop\s?off)(?:\s+chests?)?(?:\s*#?\d+)?$/.test(s)) return 'dropoff';
  if (/^(?:bring\s?to)(?:\s+chests?)?(?:\s*#?\d+)?$/.test(s)) return 'bringto';
  if (/^ignore(?:\s+chests?)?(?:\s*#?\d+)?$/.test(s)) return 'ignore';
  // 1.22.0: the Trash chest is never Storage (the bot would sort trashed items back out).
  if (/^trash(?:\s+(?:chests?|bin|can))?(?:\s*#?\d+)?$/.test(s)) return 'ignore';
  if (/^(?:food|bot food)(?:\s+chests?)?(?:\s*#?\d+)?$/.test(s)) return 'food';
  return null;
}
module.exports = { readChestName, namedRole };
