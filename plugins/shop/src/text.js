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
