// Plain text of a Minecraft name: a string, JSON text, a chat component, or network NBT of one.
function plainText(v, depth = 0) {
  if (v === null || v === undefined || depth > 24) return "";
  if (Array.isArray(v)) return v.map(x => plainText(x, depth + 1)).join("");
  if (typeof v === "object") {
    // NBT wraps every value as { type, value }.
    if (typeof v.type === "string" && "value" in v) return plainText(v.value, depth + 1);
    return plainText(v.text ?? v.translate ?? v[""], depth + 1) + plainText(v.extra, depth + 1);
  }
  const s = String(v), t = s.trim();
  if (/^[{["]/.test(t)) { try { return plainText(JSON.parse(t), depth + 1); } catch {} }
  return s;
}
const clean = v => plainText(v).replace(/§./g, "").trim();
const squash = s => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const at = p => p ? `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}` : "?";
const plainPos = p => p ? { x: p.x, y: p.y, z: p.z } : null;
module.exports = { clean, squash, at, plainPos };
