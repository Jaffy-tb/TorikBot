// Writes down for a few minutes what a bot and the server tell each other about the hall's villagers, to find out why one
// doesn't answer. Listens only: it sends nothing and changes nothing. No coordinates, no player names, nothing of the chat (names of
// players that aren't on the list stand there too); kept in memory only.
const { plain } = require("./shown");
const MOST_MS = 10 * 60000, LINES = 4000;

function record({ bot, hall, ms, count }) {
  const t0 = Date.now(), end = t0 + Math.min(MOST_MS, Math.max(5000, ms)), out = [], c = bot._client, known = new Map(), said = new Map(); let running = true;
  const say = t => { if (out.length < LINES) out.push(`${((Date.now() - t0) / 1000).toFixed(2)}s ${t}`); };
  const names = () => Object.entries(bot.players || {}).filter(([n, p]) => n.length > 2 && p?.listed !== false).map(([n]) => n).sort((a, b) => b.length - a.length);
  const clean = t => { for (const n of [bot.username, ...names()].filter(Boolean)) t = t.split(n).join("<player>"); return t.replace(/-?\d+(\.\d+)?([ ,/]+-?\d+(\.\d+)?){1,2}/g, "<numbers>").replace(/\s+/g, " ").slice(0, 200); };
  const spots = () => [...hall.spots.values()], number = s => spots().indexOf(s) + 1;
  const spotOf = e => { const p = e?.position; return p && spots().find(s => Math.abs(p.x - s.villager.x - 0.5) < 1 && Math.abs(p.z - s.villager.z - 0.5) < 1 && p.y > s.villager.y - 1.2 && p.y < s.villager.y + 3) || null; };
  const block = p => bot.registry.blocksByStateId?.[bot.world?.getBlockStateId?.(bot.entity.position.clone().set(p.x, p.y, p.z))]?.name || "?";
  const value = e => (e.metadata || [])[(bot.registry.entitiesByName?.[e.name]?.metadataKeys || []).indexOf(e.name === "text_display" ? "text" : "block_state")];
  const shows = e => { const v = value(e); return e.name === "block_display" ? bot.registry.blocksByStateId?.[v]?.name || `state ${v}` : clean(plain(v)); };
  const display = e => /^(text|block)_display$/.test(e?.name || ""), tag = e => { const v = e.name === "armor_stand" && (e.metadata || [])[2]; return v ? ` named "${clean(plain(v))}"` : ""; };
  const what = e => `${e.type === "player" ? "figure" : e.name || e.type || "nameless"} #${e.id}${e.type === "player" ? ` (in the player list: ${bot.players?.[e.username] ? "yes" : "no"})` : ""}${display(e) ? ` shows "${shows(e)}"` : tag(e)}${e.name ? "" : ` of type ${e.entityType}`}${e.vehicle ? ` on #${e.vehicle.id}` : ""}${e.isValid === false ? " NOT VALID" : ""}`;
  const at = (e, s) => ` ${(e.position.x - s.villager.x - 0.5).toFixed(2)}/${(e.position.y - s.villager.y).toFixed(2)}/${(e.position.z - s.villager.z - 0.5).toFixed(2)} off the middle`;
  const of = id => { if (!known.has(id)) { const s = spotOf(bot.entities[id]); if (!s) return null; known.set(id, s); } return `spot ${number(known.get(id))}`; };
  const dump = title => {
    say(`== ${title}, time of day ${bot.time?.timeOfDay ?? "?"}`);
    for (const s of spots()) { const l = Object.values(bot.entities).filter(e => e !== bot.entity && spotOf(e) === s); for (const e of l) known.set(e.id, s); say(`spot ${number(s)}: in front ${block(s.lectern)}, above it ${block({ ...s.lectern, y: s.lectern.y + 1 })}; ${l.map(e => what(e) + (display(e) ? "" : at(e, s))).join(" | ") || "nobody"}`); }
  };
  const states = () => { for (const s of spots()) { const t = `${s.state}, ${s.tries || 0} tries, ${s.hasLectern ? "job block" : s.plug || "nothing"} in front, bot ${hall.claims.has(s.id) ? "at it" : "-"}${s.why ? `: ${clean(s.why.replace(/ \(the server says: .*\)$/, " (the server says why)"))}` : ""}`; if (said.get(s.id) !== t) { said.set(s.id, t); say(`    spot ${number(s)} is ${t}`); } } const bag = `lecterns in the bag: ${count("lectern")}`; if (said.get("bag") !== bag) { said.set("bag", bag); say(`    ${bag}`); } };
  const IN = {
    open_window: d => say(`IN  window ${d.windowId} opens, type ${d.inventoryType}: ${clean(plain(d.windowTitle))}`), close_window: d => say(`IN  the server closes window ${d.windowId}`),
    trade_list: d => say(`IN  ${d.trades?.length} trades in window ${d.windowId}, level ${d.villagerLevel}, ${d.experience} experience`),
    entity_destroy: d => { for (const id of d.entityIds || []) if (known.has(id)) say(`IN  ${of(id)}: #${id} is taken away`); },
    spawn_entity: d => setImmediate(() => { const e = bot.entities[d.entityId]; if (running && e && of(e.id)) say(`IN  ${of(e.id)}: ${what(e)} appears`); }),
    entity_metadata: d => setImmediate(() => { const e = bot.entities[d.entityId]; if (!running || !display(e) || !of(e.id)) return; const t = shows(e); if (said.get(`#${e.id}`) !== t) { said.set(`#${e.id}`, t); say(`IN  ${of(e.id)}: ${what(e)}`); } }),
    entity_status: d => { if (of(d.entityId)) say(`IN  ${of(d.entityId)}: status ${d.entityStatus}`); },
    block_change: d => { const s = spots().find(s => s.lectern.x === d.location.x && s.lectern.y === d.location.y && s.lectern.z === d.location.z); if (s) say(`IN  spot ${number(s)}: in front is now ${bot.registry.blocksByStateId?.[d.type]?.name || d.type}`); }
  };
  const OUT = { use_entity: d => { const e = bot.entities[d.target]; say(`OUT click on ${of(d.target) || "something else"} #${d.target}, kind ${d.mouse}${e?.position ? `, ${e.position.distanceTo(bot.entity.position).toFixed(1)} blocks away` : ", not known to the bot"}`); }, window_click: d => say(`OUT click in window ${d.windowId}, slot ${d.slot}`), close_window: d => say(`OUT closes window ${d.windowId}`) };
  const safely = (list, n, d) => { if (!running || !Object.hasOwn(list, n)) return; try { list[n](d); } catch (e) { say(`(couldn't read ${n}: ${e.message})`); } };
  const hear = (d, meta) => safely(IN, meta.name, d), write = c.write, own = Object.hasOwn(c, "write"), mine = function (n, d) { safely(OUT, n, d); return write.apply(this, arguments); };
  c.on("packet", hear); c.write = mine; dump("at the start"); states();
  const timer = setInterval(() => { if (Date.now() >= end || c.ended || !bot.entity) return stop(); try { states(); } catch {} }, 250);
  function stop() {
    if (!running) return; try { dump("at the end"); } catch {} running = false; clearInterval(timer); c.removeListener("packet", hear);
    if (c.write === mine) { if (own) c.write = write; else delete c.write; }
  }
  return { stop, view: () => ({ running, seconds: Math.round((Math.min(Date.now(), end) - t0) / 1000), lines: out.length, text: out.join("\n") }) };
}
module.exports = { record };
