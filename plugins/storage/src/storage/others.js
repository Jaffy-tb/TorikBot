// Other bots or players using a chest while a storage bot works in it (storage 1.27.0): takes that
// other plugins report (shared.reportContents, even for a chest in an unfinished transfer) and
// shared chests a deposit saw. Kept in memory for 30 minutes. Sorting recovery uses it to explain
// items it cannot find (TorikNet: "Recovery could not locate all expected items", after the
// crafting bot had taken from a chest the storage bot was filling).
const KEEP_MS = 30 * 60 * 1000, MAX = 500, list = [];
function note(chestId, by, detail = null) {
  const id = Number(chestId); if (!Number.isInteger(id)) return;
  const now = Date.now(); list.push({ chestId: id, by: String(by || 'another bot'), at: now, detail });
  while (list.length && (now - list[0].at > KEEP_MS || list.length > MAX)) list.shift();
}
// Notes about any of the chest ids since time t (ms).
function since(t, ids) { const want = new Set((ids || []).map(Number)); return list.filter(e => e.at >= t && (!want.size || want.has(e.chestId))); }
module.exports = { note, since, _list: list };
