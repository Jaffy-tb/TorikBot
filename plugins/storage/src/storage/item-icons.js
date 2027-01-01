const path = require('node:path');
const fs = require('node:fs');

// Resolve only local PNGs. Item identity and transfer logic never use icon data.
const plainName = value => {
  if (typeof value !== 'string' || value.length > 160) return null;
  const id = value.toLowerCase().replace(/^minecraft:/, '');
  return /^[a-z0-9_]+$/.test(id) ? id : null;
};
const validVariant = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function safeFile(root, relative) {
  if (typeof relative !== 'string' || !/^[a-zA-Z0-9_/-]+\.png$/.test(relative)) return null;
  try {
    const base = fs.realpathSync(root);
    const file = fs.realpathSync(path.resolve(base, relative));
    if (!file.startsWith(base + path.sep) || !fs.statSync(file).isFile()) return null;
    return file;
  } catch { return null; }
}
function texturePaths(texture) {
  if (typeof texture !== 'string') return [];
  const clean = texture.replace(/^minecraft:/, '').replace(/^textures\//, '').replace(/\.png$/, '');
  if (!/^(?:items?|blocks?)\/[a-z0-9_/-]+$/.test(clean)) return [];
  const [folder, ...parts] = clean.split('/');
  const tail = parts.join('/');
  const singular = folder.replace(/s$/, '');
  return [...new Set([folder, singular, singular + 's'].flatMap(dir => [`${dir}/${tail}.png`, `textures/${dir}/${tail}.png`]))];
}
// These special models do not necessarily have a simple inventory sprite.
// Use a representative block face when no direct item texture is available.
const representative = {
  chest: 'block/oak_planks', trapped_chest: 'block/oak_planks', ender_chest: 'block/obsidian',
  shield: 'item/shield', player_head: 'block/player_head', enchanted_golden_apple: 'item/golden_apple'
};
function createResolver({load, overrideDir, version = 'auto', warn = () => {}, packIcons = null, onMissing = () => {}, extra = []}) {
  const catalogues = [];
  const seen = new Set();
  const cache = new Map();
  const versions = [...new Set([version, '26.1', '1.21.8', '1.21.7', '1.21.4'].filter(v => v && v !== 'auto'))];
  for (const v of versions) {
    try {
      const a = load(v);
      if (!a?.directory || !fs.existsSync(a.directory)) continue;
      const key = path.resolve(a.directory);
      if (!seen.has(key)) { seen.add(key); catalogues.push(a); }
    } catch (e) { warn(`Could not load icon catalogue ${v}: ${e.message}`); }
  }
  // Further picture sets, asked after the ones above (pictures downloaded from Mojang).
  for (const a of extra) if (a?.directory && fs.existsSync(a.directory) && !seen.has(path.resolve(a.directory))) { seen.add(path.resolve(a.directory)); catalogues.push(a); }
  if (!catalogues.length) warn('No local Minecraft icon catalogues available; using placeholders.');
  function catalogueTexture(texture) {
    for (const a of catalogues) for (const relative of texturePaths(texture)) {
      const file = safeFile(a.directory, relative);
      if (file) return file;
    }
    return null;
  }
  function resolve(name, variant, look) {
    const id = plainName(name);
    // Variant overrides are intentionally independent of names, including unknown custom IDs.
    if (overrideDir && validVariant(variant)) {
      const file = safeFile(overrideDir, `${variant}.png`);
      if (file) return {file, source:'custom'};
    }
    // Custom items (custom_model_data / item_model): the server's resource pack decides the look.
    const looks = cleanLook(look);
    if (packIcons && looks && id) {
      try {
        const hit = packIcons.resolve(id, looks, ref => { const file = catalogueTexture(ref); return file && fs.readFileSync(file); });
        if (hit?.buffer) return {buffer:hit.buffer, source:'pack', pack:hit.pack};
        if (hit?.texture) { const file = catalogueTexture(hit.texture); if (file) return {file, source:'pack'}; }
      } catch (e) { warn(`Resource pack icon failed for ${id}: ${e.message}`); }
    }
    if (!id) return null;
    if (overrideDir) {
      const file = safeFile(overrideDir, `${id}.png`);
      if (file) return {file, source:'custom'};
    }
    // Shown as another item: a model of Minecraft's own (a pet egg made of paper), or a block from a newer
    // version that the server sends to older ones as something else, with its real name (ViaBackwards:
    // sulfur as sandstone with "minecraft:sulfur").
    for (const real of [looks?.model, ...(looks?.cmd?.strings || [])]) {
      if (!/^minecraft:[a-z0-9_]+$/.test(real || '') || plainName(real) === id) continue;
      const hit = vanilla(plainName(real));
      if (hit) return hit;
      onMissing(plainName(real));
    }
    return vanilla(id);
  }
  function vanilla(id) {
    if (cache.has(id)) return cache.get(id);
    let result = null;
    for (const a of catalogues) {
      let mapped;
      try { mapped = a.getTexture?.(id); } catch {}
      const candidates = [a.items?.[id]?.texture, mapped, `item/${id}`, a.blocks?.[id]?.texture, `block/${id}`, `block/${id}_side`, `block/${id}_top`];
      for (const candidate of candidates) {
        for (const relative of texturePaths(candidate)) {
          const file = safeFile(a.directory, relative);
          if (file) { result = {file, source:'vanilla'}; break; }
        }
        if (result) break;
      }
      if (result) break;
    }
    // Only after trying exact mappings in every catalogue, use approximate special-model art.
    if (!result) {
      const fallback = representative[id] || (/^(?:[a-z_]+_)?shulker_box$/.test(id) ? `block/${id}` : null);
      if (fallback) for (const a of catalogues) {
        for (const relative of texturePaths(fallback)) {
          const file = safeFile(a.directory, relative);
          if (file) { result = {file, source:'approximate'}; break; }
        }
        if (result) break;
      }
    }
    if (cache.size >= 8192) cache.clear();
    cache.set(id, result);
    return result;
  }
  return {resolve, versions:catalogues.map(a=>a.version || path.basename(a.directory))};
}
// Only the fields pack-icons reads, bounded, so a URL can't feed it anything else.
function cleanLook(look) {
  if (typeof look === 'string') { if (look.length > 600) return null; try { look = JSON.parse(look); } catch { return null; } }
  if (!look || typeof look !== 'object') return null;
  const out = {};
  if (typeof look.model === 'string' && /^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(look.model) && look.model.length <= 120 && !look.model.includes('..')) out.model = look.model;
  const c = look.cmd;
  if (c && typeof c === 'object') {
    const floats = (Array.isArray(c.floats) ? c.floats : []).slice(0, 8).map(Number).filter(Number.isFinite);
    const strings = (Array.isArray(c.strings) ? c.strings : []).slice(0, 8).map(String).filter(x => x.length <= 64);
    const flags = (Array.isArray(c.flags) ? c.flags : []).slice(0, 8).map(Boolean);
    if (floats.length || strings.length || flags.length) out.cmd = {floats, strings, flags};
  }
  if (typeof look.key === 'string' && /^[a-z0-9_.-]+:[a-z0-9_]+$/.test(look.key) && look.key.length <= 80) out.key = look.key;
  return out.model || out.cmd || out.key ? out : null;
}
let resolver, fetching = false;
function defaultResolver() {
  if (!resolver) {
    let load, extra = [];
    // The minecraft-assets package if someone installed it, else the pictures downloaded from Mojang.
    // The package only knows items up to its own version: newer ones (sulfur) need Mojang's pictures too.
    const mojang = require('./mojang-assets'), opts = {log:(level,m)=>console[level]('[icons]',m), onReady:reload};
    try { load = require('minecraft-assets'); extra = [mojang.load()]; }
    catch { load = () => mojang.load(); }
    // ensure() tries again by itself every hour, so it is started once, not at every picture.
    const onMissing = () => { if (mojang.installed()) return mojang.newer(opts); if (!fetching) { fetching = true; return mojang.ensure(opts); } };
    const dataDir = path.dirname(process.env.DB_PATH || '/app/data/storage.db');
    resolver = createResolver({load, version:process.env.MC_VERSION, overrideDir:path.join(dataDir,'item-icons'), packIcons:packIcons(), onMissing, extra, warn:m=>console.warn('[icons]',m)});
    console.info('[icons] Local texture catalogues:', resolver.versions.join(', ') || 'none');
  }
  return resolver;
}
// Resource packs: data/resource-packs (dropped in by hand, or saved from the server by
// pack-capture.js), then the packs bundled with this plugin (packs/, e.g. ProjectE).
let packs;
function packIcons() {
  if (!packs) {
    const dataDir = path.dirname(process.env.DB_PATH || '/app/data/storage.db');
    packs = require('./pack-icons').createPackIcons({dirs:[{dir:path.join(dataDir,'resource-packs')},{dir:path.join(__dirname,'../../packs'),bundled:true}], warn:m=>console.warn('[icons]',m)});
  }
  return packs;
}
// New pictures arrived: look everything up again.
const reload = () => { resolver = null; packs = null; };
const resolveIcon = (name, variant, look) => defaultResolver().resolve(name, variant, look);
const iconFile = (name, variant) => resolveIcon(name, variant)?.file || null;
const iconUrl = (name, variant, look) => {
  const l = cleanLook(look);
  return '/api/icons/'+encodeURIComponent(name || 'unknown')+'?v=20'+(validVariant(variant)?'&variant='+variant:'')+(l?'&look='+encodeURIComponent(JSON.stringify(l)):'');
};
module.exports = {createResolver, resolveIcon, iconFile, iconUrl, texturePaths, plainName, cleanLook, packIcons, reload};
