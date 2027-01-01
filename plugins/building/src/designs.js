// Saved designs: schematic files in a folder of this computer (data/building-designs), offered on the page to
// plan a build with. Nothing in there is part of TorikBot, since a design belongs to whoever made it. Next to
// a file, one with the same name and .json may say more about it, all of it optional:
//   { title, author, link, about, needs: [text], steps: [text],   what the page shows; steps are for the user
//     proof: false,          leave it as it is, no torches: a mob farm
//     apart: 8,              blocks that must stay between it and any other build
//     layers: true,          built layer by layer (the default)
//     leaveOut: [block],     blocks in the file that aren't part of it, such as the ground it was saved with
//     put: [[x, y, z, "block[state]"]] }   changed blocks, counted from the lowest corner of the file
const fs = require("node:fs"), path = require("node:path");
const files = require("./files"), { Blueprint } = require("./blueprint"), { parseState } = require("./blocks");
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const KIND = /\.(litematic|schem|nbt)$/i, MOST = 100, BIG = 32 * 1024 * 1024;
const text = (v, n) => typeof v === "string" ? v.trim().slice(0, n) : "", texts = v => (Array.isArray(v) ? v : []).map(x => text(x, 500)).filter(Boolean).slice(0, 20);

function describe(raw, file) {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}, link = text(o.link, 300), apart = Number(o.apart);
  return { title: text(o.title, 60) || path.basename(file).replace(KIND, ""), author: text(o.author, 60), link: /^https:\/\/\S+$/.test(link) ? link : "", about: text(o.about, 1000), needs: texts(o.needs), steps: texts(o.steps),
    proof: o.proof !== false, layers: o.layers !== false, apart: apart > 0 ? Math.min(64, Math.round(apart)) : 0 };
}
// The part of the file that is the design: without what it leaves out, and no bigger than it has to be.
function fit(bp, raw) {
  const out = new Set((Array.isArray(raw?.leaveOut) ? raw.leaveOut : []).map(n => String(n).replace(/^minecraft:/, ""))), codes = bp.palette.map((w, c) => w && out.has(w.name) ? 0 : c);
  for (let i = 0; i < bp.cells.length; i++) bp.cells[i] = codes[bp.cells[i]];
  for (const p of Array.isArray(raw?.put) ? raw.put : []) { const s = Array.isArray(p) && parseState(p[3]); if (!s || !bp.inside(p[0], p[1], p[2])) throw bad("Its .json file puts a block where there is no room for one"); bp.set(p[0], p[1], p[2], s.name, s.props); }
  const lo = [Infinity, Infinity, Infinity], hi = [-1, -1, -1];
  for (const [i] of bp.blocks()) { const p = bp.xyz(i); [p.x, p.y, p.z].forEach((v, k) => { if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }); }
  if (hi[0] < 0) throw bad("Nothing of that design is left to build");
  const small = new Blueprint(...hi.map((h, k) => h - lo[k] + 1));
  for (let y = 0; y < small.sy; y++) for (let z = 0; z < small.sz; z++) for (let x = 0; x < small.sx; x++) { const w = bp.palette[bp.cells[bp.at(x + lo[0], y + lo[1], z + lo[2])]]; if (w) small.cells[small.at(x, y, z)] = small.code(w.name, w.props); }
  small.things = bp.things.map(t => ({ name: t.name, x: t.x - lo[0], y: t.y - lo[1], z: t.z - lo[2] })); small.label = bp.label; return small;
}

function create(dir) {
  const known = new Map();   // file -> what the page shows, read again when the file or its .json changes
  const age = f => { try { const s = fs.statSync(f); return s.isFile() ? `${s.mtimeMs}:${s.size}` : ""; } catch { return ""; } };
  const beside = f => f.replace(KIND, ".json"), names = () => { try { return fs.readdirSync(dir).filter(n => KIND.test(n)).sort().slice(0, MOST); } catch { return []; } };
  const notes = f => { try { return JSON.parse(fs.readFileSync(beside(f), "utf8").replace(/^\uFEFF/, "")); } catch (e) { if (e.code === "ENOENT") return {}; throw bad(`${path.basename(beside(f))} can't be read: ${e.message}`); } };
  function load(name) {
    const file = path.join(dir, name); if (!names().includes(name)) throw bad("That design isn't in the folder any more", 404); if (fs.statSync(file).size > BIG) throw bad("That file is over 32 MB");
    const raw = notes(file), info = describe(raw, name), bp = fit(files.read(fs.readFileSync(file), name), raw); bp.layers = info.layers; return { bp, info: { id: name, ...info } };
  }
  function list() {
    return names().map(name => {
      const f = path.join(dir, name), key = `${age(f)}|${age(beside(f))}`, had = known.get(name); if (had?.key === key) return had.view;
      let view; try { const { bp, info } = load(name); view = { ...info, size: { x: bp.sx, y: bp.sy, z: bp.sz, blocks: bp.count() } }; } catch (e) { view = { id: name, title: name, error: e.message }; }
      known.set(name, { key, view }); return view;
    });
  }
  // Adds a file sent from the page. A .json goes with the design of the same name.
  function save(name, data) {
    const n = path.basename(String(name || "").replace(/\\/g, "/")).replace(/[^\w .()+-]/g, "_").slice(0, 100); if (!KIND.test(n) && !/\.json$/i.test(n) || n.startsWith(".")) throw bad("Use a .litematic, .schem or .nbt file");
    if (KIND.test(n)) files.read(data, n); else { let o; try { o = JSON.parse(data.toString("utf8").replace(/^\uFEFF/, "")); } catch { throw bad("That .json file can't be read"); } if (!o || typeof o !== "object" || Array.isArray(o)) throw bad("That .json file doesn't describe a design"); }
    if (KIND.test(n) && !names().includes(n) && names().length >= MOST) throw bad(`The folder holds up to ${MOST} designs`);
    fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, n), t = `${f}.tmp`; fs.writeFileSync(t, data); fs.renameSync(t, f); return n;
  }
  function remove(name) { if (!names().includes(name)) throw bad("That design isn't in the folder any more", 404); const f = path.join(dir, name); fs.unlinkSync(f); try { fs.unlinkSync(beside(f)); } catch {} known.delete(name); }
  return { dir, list, load, save, remove };
}
// What bots leave to the user: things that aren't blocks, and fire. -> [{ name, count, at: [[x, y, z]] }]
function byHand(bp, origin = null) {
  const all = new Map(), add = (name, x, y, z) => { const e = all.get(name) || { name, count: 0, at: [] }; e.count++; const p = origin ? [x + origin.x, y + origin.y, z + origin.z] : [x, y, z]; if (e.at.length < 12 && !e.at.some(q => q.join() === p.join())) e.at.push(p); all.set(name, e); };
  for (const t of bp.things || []) add(t.name, t.x, t.y, t.z);
  const fire = bp.palette.map(w => /^(soul_)?fire$|^(nether|end)_portal$|^end_gateway$/.test(w?.name)); if (fire.some(Boolean)) for (let i = 0; i < bp.cells.length; i++) if (fire[bp.cells[i]]) { const p = bp.xyz(i); add(bp.palette[bp.cells[i]].name, p.x, p.y, p.z); }
  return [...all.values()];
}
module.exports = { create, describe, fit, byHand };
