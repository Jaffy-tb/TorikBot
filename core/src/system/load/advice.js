"use strict";
// Says in plain words what the numbers mean: what is slow, which bot, which part, and what helps.
const pct = share => share >= 0.095 ? `${Math.round(share * 100)}%` : share >= 0.001 ? `${(share * 100).toFixed(1)}%` : "under 0.1%";
const seconds = ms => ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;

const FULL = 0.85, BUSY = 0.6;           // of one core
const HEAVY = 0.1;                       // one bot or plugin with this much of the core stands out

const CORE = {
  server: { title: "Reading what the server sends", why: "It loads the world around it and follows everything that moves there.", help: "Fewer animals, dropped items, farms and redstone near it help, and so does a lower view distance on the server." },
  walking: { title: "Moving", why: "Its steps are worked out 20 times a second.", help: "" },
  routes: { title: "Searching for a way", why: "It keeps working out a route.", help: "It may be trying to reach something it can't get to. Look at its task and at the Errors page." },
  dashboard: { title: "This dashboard", why: "Pages that are open ask for news every few seconds.", help: "Close dashboard tabs you don't use." },
  other: { title: "Everything else", why: "", help: "" }
};
// title: plugin name -> its title on the Plugins page.
function describe(part, title = n => n) {
  if (!part.startsWith("plugin:")) return { kind: "core", ...(CORE[part] || { title: part, why: "", help: "" }) };
  const name = part.slice(7);
  return { kind: "plugin", plugin: name, title: title(name), why: "", help: "" };
}

// all: one thread's report with names filled in (web/load-routes.js). Gives [{ level, text }], worst first.
function findings(r) {
  const out = [], say = (level, text) => out.push({ level, text });
  if (!r.measuring) return [{ level: "info", text: "Measuring is switched off (setting core_load_watch)." }];
  const where = r.name ? `Group "${r.name}"` : "TorikBot";
  const top = r.bots[0], plugin = r.plugins[0], stuck = r.freezes.filter(f => f.ms >= 1000);
  const machine = r.machine.cores ? r.machine.cores.reduce((a, b) => a + b, 0) / r.machine.cores.length : null;
  const partOf = b => { const p = b.parts[0]; return p ? `mostly ${p.kind === "plugin" ? `the ${p.title} plugin` : lower(p.title)} (${pct(p.share)})` : ""; };
  if (r.busy >= FULL) say("bad", `${where} is at its limit: it is busy ${pct(r.busy)} of the time. ${r.name ? "The bots of a group" : "All bots"} share one processor core, so from here on every bot reacts late.`);
  else if (r.busy >= BUSY) say("warn", `${where} is busy ${pct(r.busy)} of the time. That still works, but there is little room for more bots.`);
  if (top && (top.share >= HEAVY || r.busy >= BUSY)) say(r.busy >= BUSY ? "warn" : "info", `${top.name} uses the most, ${pct(top.share)} of a core: ${partOf(top)}.${top.parts[0]?.help ? ` ${top.parts[0].help}` : ""}`);
  if (plugin && plugin.share >= HEAVY) {
    const own = r.shared.find(s => s.part === plugin.part);
    say(r.busy >= BUSY ? "warn" : "info", `The ${plugin.title} plugin uses ${pct(plugin.share)} of a core over all bots.${own && own.share >= plugin.share / 2 ? " Most of that is not for any single bot." : ""} To see if it is the cause, stop its job for a minute and look here again.`);
  }
  if (r.cleaning >= 0.12) say("warn", `Cleaning up memory takes ${pct(r.cleaning)} of a core. ${r.memory.heapMb > r.memory.heapLimitMb * 0.7 ? "Memory is nearly full: restart TorikBot, or run fewer bots." : "It is included in the numbers of the bots that were at work then."}`);
  if (stuck.length) {
    const worst = stuck.reduce((a, b) => b.ms > a.ms ? b : a);
    say("bad", `${where} stood still for a second or more ${stuck.length === 1 ? "once" : `${stuck.length} times`}, ${seconds(worst.ms)} at the longest${worst.by ? ` (${worst.by})` : ""}. No bot can do anything in that time.`);
  }
  if (!r.name) {
    if (machine !== null && machine >= FULL) say("bad", `The computer's processor is ${pct(machine)} in use over all its cores.${machine * r.machine.cores.length - r.cpu > r.cpu ? " Most of that is other programs." : ""}`);
    const m = r.machine.memory;
    if (m && m.freeMb < Math.max(500, m.totalMb * 0.05)) say("bad", `The computer has only ${m.freeMb} MB of memory left. Close other programs.`);
    if (r.disk && r.disk.freeMb < 1000) say("bad", `The disk with TorikBot's data has only ${r.disk.freeMb} MB left.`);
  }
  const rank = { bad: 0, warn: 1, info: 2 };
  out.sort((a, b) => rank[a.level] - rank[b.level]);
  if (!out.some(f => f.level !== "info")) out.unshift({ level: "good", text: `Nothing is slow: ${where} is busy ${pct(r.busy)} of the time.` });
  return out;
}
const lower = s => s.charAt(0).toLowerCase() + s.slice(1);

module.exports = { describe, findings, pct, seconds, CORE };
