// Icons for custom items from server resource packs (ProjectE red matter, reskinned paper...).
// A custom item is a vanilla item plus a custom_model_data or item_model component; only the
// server's resource pack says what it looks like. This module reads packs (folders or zips),
// follows the item model definition for the item's component values, and returns the texture.
// Vanilla-looking items never come from here: only a matched custom case counts.
const fs = require('node:fs');
const path = require('node:path');
const render = require('./pack-render');

const MAX_JSON = 1024 * 1024, MAX_PNG = 2 * 1024 * 1024, RELOAD_MS = 30_000;
const TEXTURE_KEYS = ['layer0', 'all', 'front', 'side', 'top', 'up', 'north', 'texture', 'particle'];

// Loads zips through core's shared reader (core rc.49+). Older cores: folders only.
function zipReader() {
  try { const lib = require('../host/bridge').get().lib; if (lib?.zip?.readZip) return lib.zip.readZip; } catch {}
  return globalThis.TorikBotLib?.zip?.readZip || null;
}

const customItems = () => { try { return require('../host/bridge').get().lib?.customItems || globalThis.TorikBotLib?.customItems || null; } catch { return globalThis.TorikBotLib?.customItems || null; } };

// A pack is {name, read(relPath) -> Buffer|null}. Paths are "assets/<ns>/...".
function folderPack(dir, name) {
  let base; try { base = fs.realpathSync(dir); } catch { return null; }
  return { name, read(rel) {
    if (!/^assets\/[a-z0-9_.-]+\/[a-z0-9_./-]+$/.test(rel) || rel.includes('..')) return null;
    try {
      const file = fs.realpathSync(path.join(base, rel));
      if (!file.startsWith(base + path.sep)) return null;
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_PNG) return null;
      return fs.readFileSync(file);
    } catch { return null; }
  } };
}
function zipPack(file, name, readZip) {
  const entries = new Map();
  for (const e of readZip(fs.readFileSync(file))) {
    if (e.isDir) continue;
    // Some packs are zipped with a top folder; strip everything before assets/.
    const i = e.name.indexOf('assets/');
    if (i < 0 || (i > 0 && e.name[i - 1] !== '/')) continue;
    const rel = e.name.slice(i);
    if (!entries.has(rel)) entries.set(rel, e);
  }
  return { name, read(rel) { try { const d = entries.get(rel)?.data(); return d && d.length <= MAX_PNG ? d : null; } catch { return null; } } };
}

const split = ref => {
  const s = String(ref || '').replace(/^#/, '');
  const [ns, p] = s.includes(':') ? s.split(':', 2) : ['minecraft', s];
  return /^[a-z0-9_.-]+$/.test(ns) && /^[a-z0-9_./-]+$/.test(p) && !p.includes('..') ? { ns, p } : null;
};
function readJson(packs, rel) {
  for (const pk of packs) {
    const b = pk.read(rel);
    if (b && b.length <= MAX_JSON) { try { return { json: JSON.parse(b.toString('utf8').replace(/^﻿/, '')), pack: pk }; } catch {} }
  }
  return null;
}

// custom_model_data as sent: 1.21.4+ {floats, flags, strings, colors}; older servers a number.
function normCmd(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number') return { floats: [raw], strings: [], flags: [] };
  if (typeof raw !== 'object') return null;
  const arr = v => Array.isArray(v) ? v : [];
  return { floats: arr(raw.floats).map(Number), strings: arr(raw.strings).map(String), flags: arr(raw.flags).map(Boolean) };
}
// The bits of an item that pick its look: item_model and custom_model_data components.
function lookOf(item) {
  if (!item) return null;
  const comps = Array.isArray(item.components) ? item.components : [];
  const get = t => comps.find(c => String(c?.type || '').replace(/^minecraft:/, '') === t)?.data;
  const model = get('item_model');
  const cmd = normCmd(get('custom_model_data'));
  const out = {};
  if (typeof model === 'string' && split(model)) out.model = model;
  if (cmd && (cmd.floats.length || cmd.strings.length || cmd.flags.length)) out.cmd = cmd;
  try { const key = customItems()?.keyOf?.(item); if (typeof key === 'string') out.key = key; } catch {}
  return out.model || out.cmd || out.key ? out : null;
}

// Walks a 1.21.4+ item model definition. Returns {model, custom} where custom means a
// custom_model_data case matched (not the fallback).
function evalDef(node, cmd, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 16) return null;
  const type = String(node.type || '').replace(/^minecraft:/, '');
  const prop = String(node.property || '').replace(/^minecraft:/, '');
  const idx = Number.isInteger(node.index) ? node.index : 0;
  if (type === 'model') return typeof node.model === 'string' ? { model: node.model, custom: false } : null;
  if (type === 'select') {
    let hit = null;
    if (prop === 'custom_model_data') {
      const v = cmd?.strings?.[idx];
      if (v != null) hit = (node.cases || []).find(c => (Array.isArray(c.when) ? c.when : [c.when]).map(String).includes(v));
    } else if (prop === 'display_context') {
      hit = (node.cases || []).find(c => (Array.isArray(c.when) ? c.when : [c.when]).includes('gui'));
    }
    if (hit) { const r = evalDef(hit.model, cmd, depth + 1); return r && { model: r.model, custom: r.custom || prop === 'custom_model_data' }; }
    return evalDef(node.fallback, cmd, depth + 1);
  }
  if (type === 'range_dispatch') {
    if (prop === 'custom_model_data') {
      const v = cmd?.floats?.[idx];
      if (Number.isFinite(v)) {
        const scaled = v * (Number.isFinite(node.scale) ? node.scale : 1);
        const entries = (node.entries || []).filter(e => Number.isFinite(e.threshold)).sort((a, b) => a.threshold - b.threshold);
        let hit = null; for (const e of entries) if (e.threshold <= scaled) hit = e;
        if (hit) { const r = evalDef(hit.model, cmd, depth + 1); return r && { model: r.model, custom: true }; }
      }
    }
    return evalDef(node.fallback, cmd, depth + 1);
  }
  if (type === 'condition') {
    if (prop === 'custom_model_data' && cmd?.flags?.[idx]) { const r = evalDef(node.on_true, cmd, depth + 1); return r && { model: r.model, custom: true }; }
    return evalDef(node.on_false, cmd, depth + 1);
  }
  if (type === 'composite') {
    for (const m of node.models || []) { const r = evalDef(m, cmd, depth + 1); if (r) return r; }
  }
  return null; // special, empty, bundle contents...
}

// Model (e.g. "item/custom/red_matter") with everything it inherits from its parents.
function mergedModel(packs, ref) {
  const out = { textures: {}, elements: null, gui: null, light: null };
  let cur = ref;
  for (let i = 0; i < 12 && cur; i++) {
    const s = split(cur); if (!s) break;
    const m = readJson(packs, `assets/${s.ns}/models/${s.p}.json`)?.json;
    if (!m) break;
    for (const [k, v] of Object.entries(m.textures || {})) if (!(k in out.textures)) out.textures[k] = v;
    if (!out.elements && Array.isArray(m.elements)) out.elements = m.elements;
    out.gui ||= m.display?.gui || null;
    out.light ||= m.gui_light || null;
    cur = m.parent;
  }
  return out;
}
// "#side" and what it points at -> texture reference
function textureOf(textures, v) {
  for (let n = 0; n < 8 && typeof v === 'string' && v.startsWith('#'); n++) v = textures[v.slice(1)];
  if (typeof v === 'object' && v?.sprite) v = v.sprite;
  return typeof v === 'string' && !v.startsWith('#') ? v : null;
}
// The one texture that stands best for a model.
function modelTexture(packs, ref, model = mergedModel(packs, ref)) {
  for (const k of [...TEXTURE_KEYS, ...Object.keys(model.textures)]) { const v = textureOf(model.textures, model.textures[k]); if (v) return v; }
  return null;
}
// 3D models, layered and animated pictures as the game shows them. null: the plain texture is
// already right, or this model can't be drawn.
function drawn(packs, model, vanilla) {
  const seen = new Map();
  let animated = false;
  const image = v => {
    const ref = textureOf(model.textures, typeof v === 'string' && !v.startsWith('#') && v in model.textures ? '#' + v : v);
    if (!ref) return null;
    if (!seen.has(ref)) {
      const s = split(ref), rel = s && `assets/${s.ns}/textures/${s.p}.png`, file = textureFile(packs, ref);
      const meta = file && readJson(packs, rel + '.mcmeta')?.json;
      const img = render.firstFrame(render.decode(file?.buffer || vanilla?.(ref)), meta);
      if (meta?.animation) animated = true;
      seen.set(ref, img);
    }
    return seen.get(ref);
  };
  let out = null;
  if (model.elements?.length) out = render.model({ elements: model.elements, gui: model.gui, front: model.light === 'front', image });
  else if ('layer0' in model.textures) {
    const all = []; for (let i = 0; `layer${i}` in model.textures; i++) { const img = image(`#layer${i}`); if (img) all.push(img); }
    if (all.length > 1) out = render.layers(all); else if (animated) out = all[0];
  } else { const ref = modelTexture(packs, null, model), img = ref && image(ref); if (animated) out = img; }
  return out ? render.encode(out) : null;
}
function textureFile(packs, ref) {
  const s = split(ref); if (!s) return null;
  for (const pk of packs) {
    const b = pk.read(`assets/${s.ns}/textures/${s.p}.png`);
    if (b && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { buffer: b, pack: pk.name };
  }
  return null;
}

// packDirs: [{dir, bundled}] searched in order. Each dir holds pack folders and/or zips.
function createPackIcons({ dirs, warn = () => {}, now = Date.now }) {
  let packs = [], stamp = '', checked = 0;
  const cache = new Map();
  function listing() {
    const out = [];
    for (const d of dirs) {
      let names = [];
      try { names = fs.readdirSync(d.dir, { withFileTypes: true }); } catch { continue; }
      const items = [];
      for (const e of names) {
        if (e.name.startsWith('.')) continue;
        const full = path.join(d.dir, e.name);
        let st; try { st = fs.statSync(full); } catch { continue; }
        if (st.isDirectory() || (st.isFile() && /\.zip$/i.test(e.name))) items.push({ full, name: e.name, dir: st.isDirectory(), mtime: st.mtimeMs, server: /^server-/.test(e.name) });
      }
      // Packs the owner dropped in by hand first, then the ones the server sent (newest first).
      items.sort((a, b) => (a.server - b.server) || (a.server ? b.mtime - a.mtime : a.name.localeCompare(b.name)));
      out.push(...items);
    }
    return out;
  }
  function load() {
    const items = listing();
    const next = items.map(i => i.full + ':' + i.mtime).join('|');
    if (next === stamp) return;
    stamp = next; cache.clear();
    const readZip = zipReader();
    packs = [];
    for (const i of items) {
      try {
        if (i.dir) { const p = folderPack(i.full, i.name); if (p) packs.push(p); }
        else if (readZip) packs.push(zipPack(i.full, i.name, readZip));
        else warn(`Resource pack ${i.name} skipped: zip packs need core rc.49 or newer`);
      } catch (e) { warn(`Resource pack ${i.name} could not be read: ${e.message}`); }
    }
  }
  function refresh(force) { if (force || now() - checked > RELOAD_MS) { checked = now(); load(); } }
  // Returns {buffer, pack} for a pack texture, {texture} for a vanilla texture a pack model
  // points at, or null when no pack has custom art for this item. vanilla(ref) reads a vanilla texture.
  function resolve(itemName, look, vanilla) {
    if (!look) return null;
    refresh(false);
    if (!packs.length) return null;
    const id = String(itemName || '').replace(/^minecraft:/, '');
    const key = id + '|' + JSON.stringify(look);
    if (cache.has(key)) return cache.get(key);
    // Its own item_model (Oraxen items: "oraxen:dark_matter"): the server's pack has that exact
    // art, which beats any guess. Bundled packs don't hold Oraxen's namespace.
    let result = look.model ? lookup(id, { model: look.model }, vanilla) : null;
    if (!result && look.cmd) result = lookup(id, { cmd: look.cmd }, vanilla);
    // A smithing-table upgrade turns a diamond tool or armor piece into netherite and keeps its
    // custom_model_data (ProjectE red matter gear on a test server). Packs usually only map the
    // diamond item, so fall back to it.
    if (!result && !look.model && /^netherite_[a-z_]+$/.test(id)) result = lookup('diamond_' + id.slice(10), look, vanilla);
    // A known custom item (core customItems, e.g. "projecte:red_matter") the server's packs don't
    // draw: the bundled pack has it under its own id (assets/projecte/items/red_matter.json),
    // whatever base item the server used (the owner's makes red matter from renamed paper).
    if (!result && look.key && customItems()?.isKey?.(look.key)) result = lookup(id, { model: look.key }, vanilla);
    if (cache.size >= 4096) cache.clear();
    cache.set(key, result);
    return result;
  }
  function lookup(id, look, vanilla) {
    let result = null;
    for (let i = 0; i < packs.length && !result; i++) {
      const own = [packs[i]];
      let picked = null;
      const def = look.model ? split(look.model) : (/^[a-z0-9_]+$/.test(id) ? { ns: 'minecraft', p: id } : null);
      const d = def && readJson(own, `assets/${def.ns}/items/${def.p}.json`);
      if (d) {
        const r = evalDef(d.json.model, look.cmd);
        // An item_model of its own is custom art even without custom_model_data.
        if (r && (r.custom || look.model)) picked = r.model;
      } else if (look.cmd && !look.model && /^[a-z0-9_]+$/.test(id)) {
        // Before 1.21.4: models/item/<id>.json "overrides" by custom_model_data (last match wins).
        const legacy = readJson(own, `assets/minecraft/models/item/${id}.json`);
        const v = look.cmd.floats[0];
        for (const o of legacy?.json?.overrides || []) {
          const want = o?.predicate?.custom_model_data;
          if (Number.isFinite(want) && Number.isFinite(v) && v >= want && typeof o.model === 'string') picked = o.model;
        }
      }
      if (!picked) continue;
      // The model may live in this pack and its textures in another (merged server packs).
      const all = [packs[i], ...packs.filter((_, j) => j !== i)], model = mergedModel(all, picked);
      const tex = modelTexture(all, picked, model);
      if (!tex) continue;
      let buffer = null; try { buffer = drawn(all, model, vanilla); } catch (e) { warn(`Could not draw ${picked}: ${e.message}`); }
      result = buffer ? { buffer, pack: packs[i].name } : textureFile(all, tex) || { texture: tex };
    }
    return result;
  }
  return { resolve, reload: () => refresh(true), packs: () => (refresh(false), packs.map(p => p.name)) };
}

module.exports = { createPackIcons, lookOf, evalDef, normCmd, modelTexture };
