// One set of settings for all tree bots, so a bot that joins works like the others. Also saved:
// which bots cut trees, where each one's forest is, and wood the server doesn't buy.
const { SPECIES } = require("./trees");
const { Vec3 } = require("vec3");
const { ask, key } = require("./util");
const DEFAULTS = Object.freeze({
  wood: [],                   // kinds of trees; empty = all
  rtpCommand: "/rtp",         // to a new forest when this one is empty; "" = goes on on foot
  rtpCooldown: 20,            // seconds between two of them
  radius: 48,                 // looks for trees this far around itself
  climb: true,                // clears leaves in the way and builds up to high logs (never near home)
  output: "home",             // home = into the chests | sell = with the command below
  sellCommand: "/sell hand",
  freeSlots: 2,               // home, or selling, when this many empty slots are left
  returnCommand: "",          // without /rtp: back to the forest after a trip home ("" = walks up to 300 blocks)
  axeName: "",                // prefers an axe with this in its name or id, for servers with special axes
  axeOnly: false,             // works with that axe only
  junk: ["*_sapling", "mangrove_propagule", "stick", "*_leaves", "leaf_litter", "*_seeds"],
  logLimit: 0                 // stops after this many logs; 0 = goes on
});
const bad = m => Object.assign(new Error(m), { status: 400 });
const NUMBERS = { rtpCooldown: [5, 1800, "Seconds between two teleports"], radius: [16, 64, "Search distance"], freeSlots: [0, 20, "Empty slots"], logLimit: [0, 10000000, "Log limit"] };
const COMMANDS = { rtpCommand: "The random teleport command", sellCommand: "The sell command", returnCommand: "The return command" };
function validate(input = {}, base = DEFAULTS) {
  const c = { ...DEFAULTS, ...base }, has = k => input[k] !== undefined;
  for (const [k, [lo, hi, label]] of Object.entries(NUMBERS)) if (has(k)) { const n = Number(input[k]); if (input[k] === "" || !Number.isFinite(n) || n < lo || n > hi) throw bad(`${label}: a number from ${lo} to ${hi}`); c[k] = Math.round(n); }
  for (const [k, label] of Object.entries(COMMANDS)) if (has(k)) {
    const s = String(input[k] ?? "").trim(); if (s && (!/^\/[^\s]/.test(s) || s.length > 100)) throw bad(`${label} starts with /`);
    if (/-?\d+[\s,]+-?\d+[\s,]+-?\d+/.test(s)) throw bad(`${label} can't hold coordinates: they would be readable in the chat`);
    c[k] = s;
  }
  for (const k of ["climb", "axeOnly"]) if (has(k)) c[k] = !!input[k];
  if (has("output")) { if (!["home", "sell"].includes(input.output)) throw bad("The wood goes home or is sold"); c.output = input.output; }
  if (has("axeName")) c.axeName = String(input.axeName ?? "").trim().slice(0, 60);
  if (has("wood")) { const w = Array.isArray(input.wood) ? input.wood : []; for (const s of w) if (!SPECIES.includes(s)) throw bad(`Unknown tree: ${s}`); c.wood = SPECIES.filter(s => w.includes(s)); if (c.wood.length === SPECIES.length) c.wood = []; }
  if (has("junk")) {
    const j = (Array.isArray(input.junk) ? input.junk : String(input.junk || "").split(/[\s,]+/)).map(s => String(s).trim().toLowerCase().replace(/^minecraft:/, "")).filter(Boolean);
    for (const s of j) if (!/^[a-z0-9_*]{1,64}$/.test(s) || s === "*") throw bad(`"${s}" isn't an item name`);
    c.junk = [...new Set(j)].slice(0, 100);
  }
  if (c.output === "sell" && !c.sellCommand) throw bad("Selling needs a sell command");
  if (c.axeOnly && !c.axeName) throw bad("Give the name of the axe it has to use");
  return c;
}
const PREFIX = "tree_harvester_", REFUSED_MS = 86400000;
function create(db) {
  const get = k => ask(() => JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(PREFIX + k)?.value || "null"));
  const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(PREFIX + k, JSON.stringify(v));
  const change = (k, fn) => { const v = get(k) || {}; fn(v); put(k, v); };
  return {
    config: () => ({ ...DEFAULTS, ...(get("settings") || {}) }),
    update(input) { put("settings", validate(input, this.config())); },
    on: id => !!(get("bots") || {})[id],
    setOn: (id, on) => change("bots", v => { if (on) v[id] = true; else delete v[id]; }),
    // { forest: { x, y, z, dimension }, home: { x, y, z } }
    places: id => (get("places") || {})[id] || {},
    setPlace: (id, name, p) => change("places", v => { v[id] = { ...v[id], [name]: p }; if (!p) delete v[id][name]; }),
    // A tree a bot was called away from, and the steps it built there.
    kept: id => { const k = (get("kept") || {})[id] || {}, at = p => new Vec3(p.x, p.y, p.z); return { ...k, tree: k.tree ? { ...k.tree, root: at(k.tree.root), logs: k.tree.logs.map(at) } : null, steps: new Map((k.steps || []).map(p => [key(p), at(p)])) }; },
    keep: (id, k) => change("kept", v => { if (k?.tree || k?.steps.size) v[id] = { ...k, steps: [...k.steps.values()] }; else delete v[id]; }),
    refused: () => { const now = Date.now(); return Object.keys(Object.fromEntries(Object.entries(get("refused") || {}).filter(([, t]) => t > now))); },
    refuse: name => change("refused", v => { v[name] = Date.now() + REFUSED_MS; }),
    clearRefused: () => put("refused", {})
  };
}
module.exports = { DEFAULTS, validate, create };
