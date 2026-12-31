// Chat components to plain text. Items arrive as NBT-shaped objects ({ type, value }) and
// window titles as JSON components ({ json, text, extra }); both nest through extra.
function plain(n) {
  if (n == null) return "";
  if (typeof n === "string") {
    const s = n.trim();
    if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) { try { return plain(JSON.parse(s)); } catch {} }
    return n;
  }
  if (typeof n === "number" || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(plain).join("");
  if (typeof n === "object" && typeof n.type === "string" && "value" in n) {
    if (n.type === "string") return String(n.value);
    if (n.type === "list") return plain(n.value?.value ?? n.value);
    if (n.type === "compound") return plain(n.value);
    return "";
  }
  if (n.json !== undefined) return plain(n.json);
  let s = "";
  if ("" in n) s += plain(n[""]);
  if (n.text !== undefined) s += plain(n.text);
  if (n.translate !== undefined && n.text === undefined) s += String(n.translate);
  if (n.extra !== undefined) s += plain(n.extra);
  return s;
}
const clean = s => s.replace(/[\uE000-\uF8FF\uFFFD]/g, "").replace(/\s+/g, " ").trim();
function lore(it) {
  const c = (it?.components || []).find(x => /lore/.test(String(x?.type)));
  const d = c?.data; const arr = Array.isArray(d) ? d : Array.isArray(d?.value) ? d.value : [];
  return arr.map(x => clean(plain(x))).filter(Boolean);
}
function describe(w) {
  if (!w) return { open: false };
  const n = w.inventoryStart ?? w.slots.length;
  return { open: true, title: clean(plain(w.title)), slots: w.slots.slice(0, n).map((it, slot) => it && !/_stained_glass_pane$/.test(it.name) && {
    slot, name: it.name, count: it.count, label: clean(plain(it.customName) || plain(it.displayName)), lore: lore(it) }).filter(Boolean) };
}
module.exports = { plain, clean, lore, describe };
// Text the way it is meant: without colour codes, and with the decorated letters many servers use
// (small capitals, full width, bold or script letters) turned into plain ones.
const SMALL = { "ᴀ": "a", "ʙ": "b", "ᴄ": "c", "ᴅ": "d", "ᴇ": "e", "ꜰ": "f", "ғ": "f", "ɢ": "g", "ʜ": "h", "ɪ": "i", "ᴊ": "j", "ᴋ": "k", "ʟ": "l", "ᴍ": "m", "ɴ": "n", "ᴏ": "o", "ᴘ": "p", "ǫ": "q", "ꞯ": "q", "ʀ": "r", "ꜱ": "s", "ᴛ": "t", "ᴜ": "u", "ᴠ": "v", "ᴡ": "w", "ʏ": "y", "ᴢ": "z" };
const tidy = s => String(s ?? "").replace(/[§&][0-9a-fk-orx]/gi, "").replace(/&#[0-9a-f]{6}/gi, "").normalize("NFKC").replace(/[\u0180-\u1dff\ua700-\ua7ff]/g, c => SMALL[c] || c).replace(/[\uE000-\uF8FF\uFFFD\u200b-\u200d\u2060\ufeff\u00ad]/g, "").replace(/[’‘`´]/g, "'").replace(/\s+/g, " ").trim();
Object.assign(module.exports, { tidy });
