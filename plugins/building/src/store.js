// Builds (settings key building_builds), which bot works on which (building_bots), the plans (one
// packed row each) and the helper blocks still standing. A build holds all its settings, so a bot
// added to it takes them as they are (the owner's rule for jobs).
const zlib = require("node:zlib");
const { Blueprint } = require("./blueprint");
const planner = require("./planner"), { clean: cleanName } = require("./endermite");
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const DEFAULTS = Object.freeze({
  name: "Base", kind: "rooms",         // rooms: made from the list of rooms · file: a schematic
  plan: {},                            // the room planner's settings
  file: "",                            // the schematic's file name
  design: null,                        // what a saved design says about itself (designs.js), when it came from one
  turn: 0,                             // quarter turns
  at: null,                            // { x, y, z } where the entrance is (rooms) or the lowest north-west corner (file)
  clear: true,                         // dig natural blocks out of the way
  crops: false,                        // also dig crops, cane, cactus, pumpkins and melons that stand there
  useBooks: false,                     // Crafting may use books up for bookshelves, lecterns and enchanting tables
  proofFile: true,                     // a schematic: add lights and slabs so nothing spawns in it
  returnCommand: "", homeCommand: "/home", returnWaitSeconds: 10, walkMax: 200,
  hikeMax: 5000,                       // without /home and /tpa it walks back to the build when it is this near (0: never)
  gear: true,                          // a crew on its own: every bot first makes itself a full set of diamond tools and armor
  alone: false,                        // the crew is on its own: no storage, no other plugins' bots, it mines and crafts for itself
  keepsakes: false,                    // that crew puts things with a name of their own (a server's keys, starter gear) into a chest of the storage room
  later: [],                           // types of rooms that can wait: nothing is fetched or built for them until they come off this list
  shop: false,                         // bots may buy what is missing in the server's /shop, and sell what they gather for that
  shopOnly: false,                     // but only what they can't gather or make by themselves, however long that takes
  shopStart: false,                    // they may also buy potatoes and carrots there, to plant a crop farm that has too few (starts.js)
  shopLimit: null,                     // most money it may spend on this build, beyond what its bots earn (null: no limit)
  shopKeep: 0,                         // money every bot keeps
  bringBots: true,                     // a bot at the build lets the others in with /tpa and /tpaccept
  endermite: true,                     // a base with an Enderman grinder: bots keep an endermite at its place over the hole (lure.js)
  endermiteName: "",                   // what it is called (empty: a joke name)
  endermiteBot: null,                  // the bot that does it (null: whoever of a crew on its own has time)
  dimension: null,                     // the world the place is in (null: not known)
  rtpCommand: "/rtp", spawnCommand: "/spawn", setHomeCommand: "/sethome", tpaCommand: "/tpa {name}", acceptCommand: "/tpaccept {name}",
  done: false
});
const num = (v, lo, hi, name) => { const n = Number(v); if (v === "" || v === null || !Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number from ${lo} to ${hi}`); return Math.round(n); };
function pos(v) {
  if (v === null || v === "" || v === undefined) return null;
  const p = (typeof v === "string" ? v.trim().split(/[\s,]+/) : [v.x, v.y, v.z]).map(x => x === "" || x == null ? NaN : Number(x));
  if (p.length !== 3 || !p.every(Number.isFinite)) throw bad("The place must be three numbers: x y z");
  return { x: Math.floor(p[0]), y: Math.floor(p[1]), z: Math.floor(p[2]) };
}
function command(v, name) { const s = String(v ?? "").trim(); if (s && (!s.startsWith("/") || s.length > 100 || /[\r\n]/.test(s))) throw bad(`${name} must start with / (or be empty)`); return s; }
function validate(input = {}, base = DEFAULTS, reg) {
  const c = { ...DEFAULTS, ...base }, has = k => input[k] !== undefined;
  if (has("name")) { const n = String(input.name).trim(); if (!n || n.length > 40) throw bad("The name is 1 to 40 characters"); c.name = n; }
  if (has("plan")) c.plan = planner.validate(input.plan || {}, c.plan, reg);
  if (has("turn")) c.turn = ((num(input.turn, 0, 3, "Turn") % 4) + 4) % 4;
  if (has("at")) c.at = pos(input.at);
  for (const k of ["clear", "crops", "useBooks", "proofFile", "bringBots", "alone", "gear", "keepsakes", "shop", "shopOnly", "shopStart", "endermite"]) if (has(k)) c[k] = !!input[k];
  if (!c.shopStart) { delete c.startBought; delete c.startPrice; }   // how many were bought and for how much: switched off and on again it counts from nothing
  if (has("endermiteName")) c.endermiteName = cleanName(input.endermiteName);
  if (has("endermiteBot")) c.endermiteBot = input.endermiteBot === null || input.endermiteBot === "" ? null : num(input.endermiteBot, 1, 1e9, "The bot for the endermite");
  if (has("later")) { const l = input.later; if (!Array.isArray(l) || l.length > 40 || l.some(t => !Object.hasOwn(require("./rooms").ROOMS, t))) throw bad("Rooms that can wait: a list of room types"); c.later = [...new Set(l)]; }
  if (has("shopLimit")) c.shopLimit = input.shopLimit === null || input.shopLimit === "" ? null : num(input.shopLimit, 0, 1e12, "The most to spend");
  if (has("shopKeep")) c.shopKeep = num(input.shopKeep || 0, 0, 1e12, "What every bot keeps");
  if (has("returnCommand")) c.returnCommand = command(input.returnCommand, "The return command");
  if (has("homeCommand")) c.homeCommand = command(input.homeCommand, "The home command") || "/home";
  for (const [k, name] of [["rtpCommand", "The random teleport command"], ["spawnCommand", "The spawn command"]]) if (has(k)) c[k] = command(input[k], name);
  if (has("setHomeCommand")) c.setHomeCommand = command(input.setHomeCommand, "The command to save a home") || DEFAULTS.setHomeCommand;
  // Without the name in it, an accept could let a stranger in.
  for (const [k, name] of [["tpaCommand", "The teleport request"], ["acceptCommand", "Accepting a teleport"]]) if (has(k)) { c[k] = command(input[k], name) || DEFAULTS[k]; if (!c[k].includes("{name}")) throw bad(`${name} must contain {name}`); }
  if (has("returnWaitSeconds")) c.returnWaitSeconds = num(input.returnWaitSeconds, 0, 120, "Teleport wait");
  if (has("walkMax")) c.walkMax = num(input.walkMax, 0, 5000, "Walking distance");
  if (has("hikeMax")) c.hikeMax = num(input.hikeMax, 0, 20000, "How far it walks without a command");
  return c;
}
// A plan as one packed buffer, and back.
function pack(bp) {
  const head = Buffer.from(JSON.stringify({ sx: bp.sx, sy: bp.sy, sz: bp.sz, palette: bp.palette.slice(1), late: [...bp.late], sealed: bp.sealed, dark: bp.dark, groups: bp.groups, entrance: bp.entrance, hasGroup: !!bp.group, report: bp.report, label: bp.label, areas: bp.areas, doors: bp.doors, openings: bp.openings, things: bp.things, layers: bp.layers, after: [...bp.after], carts: bp.carts, middle: bp.middle || undefined, floors: bp.floors || undefined, frame: bp.frame })), len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  return zlib.deflateSync(Buffer.concat([len, head, Buffer.from(bp.cells.buffer, bp.cells.byteOffset, bp.cells.byteLength), bp.group ? Buffer.from(bp.group) : Buffer.alloc(0)]));
}
function unpack(buf) {
  const b = zlib.inflateSync(buf), n = b.readUInt32LE(0), h = JSON.parse(b.subarray(4, 4 + n)), bp = new Blueprint(h.sx, h.sy, h.sz), size = h.sx * h.sy * h.sz;
  bp.cells = new Uint16Array(size); Buffer.from(bp.cells.buffer).set(b.subarray(4 + n, 4 + n + size * 2));
  const map = [0, ...h.palette.map(p => bp.code(p.name, p.props))]; if (map.some((c, i) => c !== i)) for (let i = 0; i < size; i++) bp.cells[i] = map[bp.cells[i]]; if (h.hasGroup) bp.group = new Uint8Array(b.subarray(4 + n + size * 2, 4 + n + size * 3));
  bp.late = new Map(h.late); bp.sealed = h.sealed || []; bp.dark = h.dark || []; bp.groups = h.groups || undefined; bp.entrance = h.entrance; bp.report = h.report; bp.label = h.label; bp.areas = h.areas || []; if (h.doors) bp.doors = h.doors; bp.openings = h.openings || []; bp.things = h.things || []; bp.layers = !!h.layers; bp.after = new Map(h.after || []); bp.carts = h.carts || []; if (h.floors) Object.assign(bp, { floors: h.floors, frame: h.frame, middle: h.middle }); return bp;
}
function create(db) {
  db.exec("CREATE TABLE IF NOT EXISTS building_plans(id INTEGER, kind TEXT, data BLOB, PRIMARY KEY(id, kind))");
  const get = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));
  let state = null, working = null;
  // Bots in several threads: what another thread wrote is read again.
  for (const [k, drop] of [["building_builds", () => { state = null; }], ["building_bots", () => { working = null; }], ["building_lent", () => { away = null; }]]) db.onOtherWrite?.(k, drop);
  const raw = () => state || (state = (s => s && Array.isArray(s.list) ? s : { next: 1, list: [] })(get("building_builds")));
  // Before 1.0.2 every build came with /home build. A second home breaks the plain /home on many servers.
  if (!raw().v) { const old = raw().list.length; raw().v = 2; for (const b of raw().list) if (b.returnCommand === "/home build") b.returnCommand = ""; if (old) put("building_builds", raw()); }
  const save = () => put("building_builds", raw());
  const builds = () => raw().list.map(b => ({ ...DEFAULTS, ...b })), build = id => builds().find(b => b.id === Number(id)) || null;
  const add = v => { const b = { ...v, id: raw().next++ }; raw().list.push(b); save(); setStood(b.id, { cols: [], had: [] }); return b; };
  const set = (id, v) => { const i = raw().list.findIndex(b => b.id === Number(id)); if (i < 0) throw bad("No such build", 404); raw().list[i] = { ...v, id: Number(id) }; save(); return raw().list[i]; };
  const remove = id => { raw().list = raw().list.filter(b => b.id !== Number(id)); save(); db.prepare("DELETE FROM building_plans WHERE id=?").run(Number(id)); put(`building_temps_${id}`, []); setStood(id, null); setTasks(id, null); setUnmet(id, null); setLure(id, null); };
  const bots = () => working || (working = get("building_bots") || {});
  const setBot = (id, build) => { const b = { ...bots() }; if (build) b[id] = Number(build); else delete b[id]; working = b; put("building_bots", b); };
  // The jobs that wait while their bot builds: { bot id: { jobs: [names], back: {x, y, z} } }.
  let away = null; const lent = () => away || (away = get("building_lent") || {}), setLent = (id, v) => { const l = { ...lent() }; if (v) l[id] = v; else delete l[id]; away = l; put("building_lent", l); };
  const savePlan = (id, kind, bp) => db.prepare("INSERT OR REPLACE INTO building_plans(id,kind,data) VALUES(?,?,?)").run(Number(id), kind, pack(bp));
  const plan = (id, kind) => { const r = db.prepare("SELECT data FROM building_plans WHERE id=? AND kind=?").get(Number(id), kind); return r ? unpack(r.data) : null; };
  const dropPlan = (id, kind) => db.prepare("DELETE FROM building_plans WHERE id=? AND kind=?").run(Number(id), kind);
  // What stood around a build before the bots began (project.js). Builds from before that was noted have none.
  const stood = id => get(`building_before_${id}`), setStood = (id, v) => put(`building_before_${id}`, v);
  const temps = id => get(`building_temps_${id}`) || [], setTemps = (id, l) => put(`building_temps_${id}`, l);
  // What its bots did last, and how often they changed (tracker.js).
  const tasks = id => get(`building_tasks_${id}`), setTasks = (id, v) => put(`building_tasks_${id}`, v);
  // What they couldn't get themselves, and why something was bought (unmet.js).
  const unmet = id => get(`building_unmet_${id}`), setUnmet = (id, v) => put(`building_unmet_${id}`, v);
  // The endermite over its Enderman grinder: what is known of it (lure.js).
  const lure = id => get(`building_endermite_${id}`), setLure = (id, v) => put(`building_endermite_${id}`, v);
  // Bots whose only home is at a build: { bot id: { at, dimension } | { pending: true } | { refused: text } },
  // and crews on their way to a build: { build id: { lead, want, members: [...] } } (crew.js).
  const homes = () => get("building_homes") || {}, setHome = (id, v) => { const h = homes(); if (v) h[id] = v; else delete h[id]; put("building_homes", h); };
  const crews = () => get("building_crews") || {}, setCrew = (id, v) => { const c = crews(); if (v) c[id] = v; else delete c[id]; put("building_crews", c); };
  return { get, homes, setHome, crews, setCrew, builds, build, add, set, remove, bots, setBot, lent, setLent, savePlan, plan, dropPlan, temps, setTemps, stood, setStood, tasks, setTasks, unmet, setUnmet, lure, setLure };
}
module.exports = { create, pos, validate, pack, unpack, DEFAULTS };
