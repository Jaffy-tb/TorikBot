// Boxes to dig out: what the owner enters, how it is checked and how it is saved.
const { readPoint } = require("./settings");
const { ask } = require("./util");

const KEY = "gathering_boxes";
const MAX_SIDE = 256, MAX_BLOCKS = 1000000, NEAR_BASE = 96;
const DIMENSIONS = ["overworld", "the_nether", "the_end"];
const plainName = d => String(d || "").replace(/^minecraft:/, "");
const fail = (message, more = {}) => Object.assign(new Error(message), { status: 400, ...more });
const AXES = ["x", "y", "z"];

const contains = (box, p) => AXES.every(a => p[a] >= box.min[a] && p[a] <= box.max[a]);
const sizeOf = box => ({ x: box.max.x - box.min.x + 1, y: box.max.y - box.min.y + 1, z: box.max.z - box.min.z + 1 });
// From a point to the nearest block of the box; 0 inside.
const distanceTo = (box, p) => Math.hypot(...AXES.map(a => Math.max(box.min[a] - p[a], 0, p[a] - box.max[a])));
const overlap = (a, b) => AXES.every(k => a.min[k] <= b.max[k] && a.max[k] >= b.min[k]);

// The new record out of what was entered and the one there was. Throws what the owner can put right.
function read(input, old = null) {
  const given = { ...(old || {}), ...input }, a = readPoint(input.corner1 ?? old?.min, "First corner"), b = readPoint(input.corner2 ?? old?.max, "Second corner");
  if (!a || !b) throw fail("A box needs both corners: x, y and z each");
  const box = {
    id: old?.id, name: String(given.name || "").trim().slice(0, 40) || "Box",
    min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) }, max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) },
    dimension: plainName(given.dimension) || "overworld", bots: [...new Set((Array.isArray(given.bots) ? given.bots : []).map(Number).filter(Number.isFinite))],
    command: String(given.command ?? "").trim(), takeStairs: given.takeStairs === undefined ? true : given.takeStairs !== "false" && !!given.takeStairs,
    atBase: given.atBase === true || given.atBase === "true"
  };
  if (!DIMENSIONS.includes(box.dimension)) throw fail("Choose the Overworld, the Nether or the End");
  const s = sizeOf(box);
  if (AXES.some(k => s[k] > MAX_SIDE)) throw fail(`A box can be ${MAX_SIDE} blocks long, wide and high at most; this one is ${s.x} x ${s.y} x ${s.z}`);
  if (s.x * s.y * s.z > MAX_BLOCKS) throw fail(`That is ${(s.x * s.y * s.z).toLocaleString("en-US")} blocks. ${MAX_BLOCKS.toLocaleString("en-US")} is the most for one box; split it up`);
  if (box.min.y < -64 || box.max.y > 319) throw fail("The height has to be between -64 and 319");
  // Bots walk in and out over stairs along the walls, and those need two blocks each way.
  if (Math.min(s.x, s.z) < 2 && s.y > 4) throw fail("A box deeper than 4 has to be at least 2 blocks wide both ways, or no stairs fit in and the bots can't get out");
  if (box.command && (!box.command.startsWith("/") || box.command.length > 100)) throw fail("The command to get there must start with / and be at most 100 characters");
  if (/-?\d+(\.\d+)?[\s,]+-?\d+(\.\d+)?[\s,]+-?\d+/.test(box.command)) throw fail("The command to get there can't hold coordinates: they would be readable in the chat. Use a named home or warp");
  // What was done and where the stairs begin only counts for the same box, and so does the yes to digging at the base.
  if (old && AXES.every(k => old.min[k] === box.min[k] && old.max[k] === box.max[k]) && old.dimension === box.dimension) Object.assign(box, { on: !!old.on, stairs: old.stairs, progress: old.progress, doneAt: old.doneAt, before: old.before });
  else if (old && input.atBase === undefined) box.atBase = false;
  return box;
}

function createBoxes(db, now = Date.now) {
  let kept = { text: null, list: [], at: 0, v: undefined };
  const version = () => { const v = db.settingsVersion; return typeof v === "function" ? v.call(db) : v; };
  // Asked for in every round of every bot: looked up again after a settings write, or a second later.
  function data() {
    const v = version(); if (kept.text !== null && kept.v === v && now() - kept.at < 1000) return kept;
    const text = ask(() => db.prepare("SELECT value FROM settings WHERE key=?").get(KEY)?.value, null) || "{}";
    if (text !== kept.text) { const d = ask(() => JSON.parse(text), {}); kept = { text, list: Array.isArray(d?.list) ? d.list : [], last: Number(d?.last) || 0 }; }
    kept.at = now(); kept.v = v; return kept;
  }
  const save = (list, last) => { db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(KEY, JSON.stringify({ last, list })); kept.text = null; };
  const get = id => data().list.find(b => String(b.id) === String(id)) || null;
  return {
    list: () => data().list, get,
    // The box this bot digs right now, if any.
    of: botId => data().list.find(b => b.on && b.bots.some(i => String(i) === String(botId))) || null,
    // What would be saved, without saving it.
    check: input => read(input, get(input.id)),
    put(input) {
      const d = data(), old = input.id !== undefined && input.id !== null && input.id !== "" ? get(input.id) : null;
      if (input.id && !old) throw Object.assign(new Error("That box is gone"), { status: 404 });
      const box = read(input, old);
      if (old) save(d.list.map(b => b.id === old.id ? box : b), d.last);
      else { if (d.list.length >= 50) throw fail("50 boxes is the most. Remove one first"); box.id = d.last + 1; save([...d.list, box], box.id); }
      return get(box.id);
    },
    change(id, more) { const d = data(); if (!get(id)) return null; save(d.list.map(b => String(b.id) === String(id) ? { ...b, ...more } : b), d.last); return get(id); },
    remove(id) { const d = data(); save(d.list.filter(b => String(b.id) !== String(id)), d.last); }
  };
}
module.exports = { createBoxes, read, contains, sizeOf, distanceTo, overlap, plainName, NEAR_BASE, KEY };
