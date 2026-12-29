"use strict";
// Places that must not be read back anywhere (rc.125): a plugin names them (stash holder: the stashes),
// and coordinates near one are taken out of the activity log, the Errors page and the bots' consoles,
// whichever plugin wrote the line. The plugin's own page is the only place that shows them.
const providers = [];
const NUM = String.raw`-?\d+(?:\.\d+)?`, SEP = String.raw`["'\s,;/|:=xyz{}()]{1,12}`;
const TRIPLE = new RegExp(`(?<![\\w.])(${NUM})${SEP}(${NUM})${SEP}(${NUM})(?![\\w.]*\\d)`, "gi");
// fn() -> [{ x, z, r }]
function add(fn) { providers.push(fn); return () => { const i = providers.indexOf(fn); if (i >= 0) providers.splice(i, 1); }; }
function places() { const out = []; for (const fn of providers) { try { out.push(...(fn() || [])); } catch {} } return out; }
function hide(text) {
  if (!providers.length || typeof text !== "string" || !/\d/.test(text)) return text;
  const list = places(); if (!list.length) return text;
  return text.replace(TRIPLE, (all, x, y, z) => list.some(p => Math.abs(x - p.x) <= p.r && Math.abs(z - p.z) <= p.r) ? "a hidden place" : all);
}
function hideDetails(d) {
  if (d == null || !providers.length) return d;
  try { const s = JSON.stringify(d), h = hide(s); if (h === s) return d; try { return JSON.parse(h); } catch { return { hidden: "details with a hidden place" }; } } catch { return d; }
}
module.exports = { add, hide, hideDetails };
