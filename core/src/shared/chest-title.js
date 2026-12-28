// Shared by several plugins (core/src/shared, via ctx.lib).
// Read a container window's title as plain text. Titles arrive as strings, JSON chat
// components or network NBT (same rules as the storage plugin's chest-name.js).
function flatten(value, depth = 0) {
  if (depth > 20 || value == null) return undefined;
  if (typeof value === "string") {
    const s = value.trim();
    if (/^[{["]/.test(s)) { try { return flatten(JSON.parse(s), depth + 1); } catch { /* a literal name */ } }
    return value;
  }
  if (Array.isArray(value)) {
    const parts = value.map(v => flatten(v, depth + 1));
    return parts.some(v => v === undefined) ? undefined : parts.join("");
  }
  if (typeof value !== "object") return undefined;
  if (["compound", "string", "list"].includes(value.type) && "value" in value) {
    const inner = value.value;
    if (value.type === "list" && inner && !Array.isArray(inner) && Array.isArray(inner.value)) return flatten(inner.value, depth + 1);
    return flatten(inner, depth + 1);
  }
  let base;
  if ("text" in value) base = flatten(value.text, depth + 1);
  else if ("translate" in value) base = flatten(value.translate, depth + 1);
  else if ("extra" in value) base = "";
  else if (typeof value.toString === "function" && value.toString !== Object.prototype.toString) return String(value.toString());
  else return undefined;
  if (base === undefined) return undefined;
  if ("extra" in value) { const extra = flatten(value.extra, depth + 1); if (extra === undefined) return undefined; base += extra; }
  return base;
}
// "dumpchest", "Dump Chest", "§6dumpchest" all match the name "dumpchest".
const norm = s => String(s || "").replace(/§[0-9a-fk-or]/gi, "").toLowerCase().replace(/[\s_-]+/g, "");
function titleText(title) { const t = flatten(title); return t === undefined ? null : t.replace(/§[0-9a-fk-or]/gi, "").trim(); }
function titleMatches(title, name) { const t = flatten(title); return t !== undefined && !!norm(name) && norm(t) === norm(name); }
module.exports = { titleText, titleMatches, norm };
