// Minecraft's own item and block pictures. They belong to Mojang, so TorikBot doesn't include
// them: the first time it runs it downloads the current game file from Mojang (about 30 MB, the
// same file the Minecraft launcher downloads), checks it, and keeps only the pictures in
// data/minecraft-pictures/<version>/. Until that is done, items show without a picture.
// TORIKBOT_PICTURES=off switches the download off.
const fs = require("node:fs"), path = require("node:path"), zlib = require("node:zlib"), crypto = require("node:crypto");

const MANIFEST = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const DATA = () => process.env.TORIKBOT_DATA_DIR || path.dirname(process.env.DB_PATH || "/app/data/storage.db");
const ROOT = () => path.join(DATA(), "minecraft-pictures");
const RETRY_MS = 60 * 60 * 1000;
const FORMAT = 1;
const sha1 = b => crypto.createHash("sha1").update(b).digest("hex");
const bare = s => String(s || "").replace(/^minecraft:/, "");

function installed(root = ROOT()) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(root, "current.json"), "utf8"));
    const directory = path.join(root, info.folder);
    return info.format === FORMAT && /^[\w.-]+$/.test(info.folder) && fs.existsSync(directory) ? { ...info, directory } : null;
  } catch { return null; }
}
// In the shape item-icons.js expects from a catalogue.
function load() {
  const at = installed();
  if (!at) return null;
  let map = {}; try { map = JSON.parse(fs.readFileSync(path.join(at.directory, "items.json"), "utf8")); } catch {}
  const items = Object.create(null);
  for (const [k, v] of Object.entries(map)) items[k] = { texture: v };
  return { version: at.version, directory: at.directory, items, blocks: {}, getTexture: () => null };
}

// The wanted entries of a zip, by name. The file's checksum was verified before this.
function* entries(b, want) {
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error("the download is not a zip file");
  let p = b.readUInt32LE(e + 16);
  while (p + 46 <= b.length && b.readUInt32LE(p) === 0x02014b50) {
    const method = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42);
    const name = b.toString("utf8", p + 46, p + 46 + nl);
    p += 46 + nl + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    if (!want.test(name)) continue;
    const s = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(s, s + size);
    yield [name, method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 4 << 20 }) : raw];
  }
}
const WANT = /^assets\/minecraft\/(?:textures\/(?:item|block)\/[a-z0-9_/]+\.png|models\/(?:item|block)\/[a-z0-9_/]+\.json|items\/[a-z0-9_]+\.json)$/;

// Item name -> the picture that shows it best, from the game's item and block models.
function pictureMap(models, defs, has) {
  const firstModel = v => {
    if (!v || typeof v !== "object") return null;
    if (typeof v.model === "string") return bare(v.model);
    if (typeof v.base === "string") return bare(v.base);
    for (const k of Object.keys(v)) { const m = firstModel(v[k]); if (m) return m; }
    return null;
  };
  const textures = name => {
    const out = {};
    for (let n = name, i = 0; n && models[n] && i < 20; i++, n = bare(models[n].parent))
      for (const [k, v] of Object.entries(models[n].textures || {})) if (!(k in out)) out[k] = typeof v === "string" ? v : v?.sprite;
    return out;
  };
  const map = {};
  for (const id of new Set([...Object.keys(defs), ...Object.keys(models).filter(n => n.startsWith("item/")).map(n => n.slice(5))])) {
    const t = textures(firstModel(defs[id]?.model) || `item/${id}`);
    const follow = k => { let v = t[k]; for (let i = 0; i < 10 && typeof v === "string" && v.startsWith("#"); i++) v = t[v.slice(1)]; return typeof v === "string" ? bare(v) : null; };
    for (const k of ["layer0", "front", "side", "all", "texture", "cross", "north", "top", "wall", "pane", "particle", ...Object.keys(t)]) {
      const v = follow(k);
      if (v && has.has(v)) { map[id] = v; break; }
    }
  }
  return map;
}

const breathe = () => new Promise(r => setImmediate(r));
async function get(url, { json = false, timeout = 30000 } = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return json ? { buf, data: JSON.parse(buf) } : { buf };
}
async function download({ manifest = MANIFEST, root = ROOT(), have = null } = {}) {
  const { data: list } = await get(manifest, { json: true });
  const entry = list.versions.find(v => v.id === list.latest.release);
  if (!entry) throw new Error("Mojang's version list has no current release");
  if (have && entry.id === have) return null;
  const meta = await get(entry.url, { json: true });
  if (entry.sha1 && sha1(meta.buf) !== entry.sha1) throw new Error("the version details did not match their checksum");
  const client = meta.data.downloads.client;
  const { buf: jar } = await get(client.url, { timeout: 15 * 60000 });
  if (sha1(jar) !== client.sha1) throw new Error("the game file did not match its checksum");
  const version = String(entry.id).replace(/[^\w.-]/g, "_"), folder = version, tmp = path.join(root, `.new-${version}`), out = path.join(root, folder);
  fs.rmSync(tmp, { recursive: true, force: true });
  const models = {}, defs = {}, has = new Set(); let n = 0;
  for (const [name, data] of entries(jar, WANT)) {
    const rel = name.slice("assets/minecraft/".length);
    if (rel.startsWith("textures/")) {
      const file = path.join(tmp, rel.slice(9)); await fs.promises.mkdir(path.dirname(file), { recursive: true }); await fs.promises.writeFile(file, data);
      has.add(rel.slice(9, -4));
    } else { try { const j = JSON.parse(data); if (rel.startsWith("models/")) models[rel.slice(7, -5)] = j; else defs[rel.slice(6, -5)] = j; } catch {} }
    if (++n % 50 === 0) await breathe();   // the bots share this thread
  }
  if (!has.size) throw new Error("the game file held no pictures");
  fs.writeFileSync(path.join(tmp, "items.json"), JSON.stringify(pictureMap(models, defs, has)));
  fs.rmSync(out, { recursive: true, force: true });
  fs.renameSync(tmp, out);
  fs.writeFileSync(path.join(root, "current.json"), JSON.stringify({ format: FORMAT, version: entry.id, folder }));
  return { version: entry.id, pictures: has.size };
}

let running = null;
// Fetches the pictures once, in the background. onReady() runs after a download.
function ensure({ log = () => {}, onReady = () => {}, retryMs = RETRY_MS, ...opts } = {}) {
  if (running || installed(opts.root) || /^(off|false|0)$/i.test(process.env.TORIKBOT_PICTURES || "")) return running;
  log("info", "Downloading Minecraft's item pictures from Mojang (about 30 MB, only once)");
  running = download(opts).then(r => { log("info", `Item pictures ready: ${r.pictures} from Minecraft ${r.version}`); onReady(); return r; })
    .catch(e => { log("warn", `Could not download the item pictures (${e.cause?.code || e.message}). Items show without pictures; trying again in an hour.`); setTimeout(() => ensure({ log, onReady, retryMs, ...opts }), retryMs).unref(); return null; })
    .finally(() => { running = null; });
  return running;
}
// An item of a newer Minecraft than the pictures came from: fetches the current ones, if there are newer.
// Asked at most once a day; the old pictures stay until the new ones are complete.
let asked = -Infinity;
function newer({ log = () => {}, onReady = () => {}, now = Date.now(), ...opts } = {}) {
  const at = installed(opts.root);
  if (running || !at || now - asked < 24 * 3600000 || /^(off|false|0)$/i.test(process.env.TORIKBOT_PICTURES || "")) return running;
  asked = now;
  running = download({ ...opts, have: at.version }).then(r => { if (r) { log("info", `Item pictures updated: Minecraft ${r.version}`); onReady(); if (installed(opts.root)?.directory !== at.directory) fs.rmSync(at.directory, { recursive: true, force: true }); } return r; })
    .catch(e => { log("warn", `Could not update the item pictures (${e.cause?.code || e.message}). Newer items keep their old pictures; trying again tomorrow.`); return null; })
    .finally(() => { running = null; });
  return running;
}
module.exports = { load, ensure, newer, download, installed, pictureMap };
