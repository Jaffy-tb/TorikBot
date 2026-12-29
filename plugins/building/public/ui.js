// Base building page (Jobs) and the menu on a building bot's own page.
(function () {
  const inp = "background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:5px 8px;font:inherit", row = "display:flex;gap:8px;align-items:end;flex-wrap:wrap";
  const words = n => String(n || "").replace(/_/g, " "), num = n => n == null ? "?" : Number(n).toLocaleString(), h3 = t => `<h3 style="grid-column:1/-1;margin:14px 0 0">${t}</h3>`, xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  const esc = s => TorikUI.esc(String(s ?? ""));
  const SITES = { sky: "In the sky", underground: "Underground", ground: "On the ground" }, PROOF = { both: "Blocks mobs can't spawn on, and light", blocks: "Only blocks mobs can't spawn on (slabs, glass)", light: "Only light (torches)" };
  const DOORS = { iron_door: "Iron door with buttons", open: "Open doorway", closed: "Walled shut" }, WAYS = ["East", "South", "West", "North"];

  // Colors for the picture of one layer, by what a block is.
  const COLORS = [[/glass/, "#8fc9da"], [/water/, "#3b6fd1"], [/lava|magma/, "#e0661f"], [/torch|lantern|glowstone|shroomlight|froglight|lamp/, "#ffd75e"], [/chest|barrel/, "#b97a2e"], [/furnace|smoker/, "#77716b"], [/slab/, "#7c8a92"], [/deepslate/, "#4a4d55"], [/cobblestone|^stone|andesite|tuff/, "#6f7472"], [/farmland|dirt|mud/, "#7a5230"], [/sand/, "#d9cb95"], [/wheat|carrots|potatoes|beetroots|stem|cane|cactus|sapling/, "#5fae49"], [/pumpkin/, "#db8420"], [/melon/, "#8fbf3a"], [/bookshelf|lectern|_planks|fence|_log|trapdoor|door/, "#9c6f3c"], [/anvil|hopper|iron|rail/, "#aeb4ba"], [/redstone|piston|observer|repeater|comparator/, "#c0483c"], [/bed$/, "#c65a6e"], [/brewing|enchanting|obsidian/, "#7a5bb5"]];
  const colorOf = n => { for (const [r, c] of COLORS) if (r.test(n)) return c; let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 30% 52%)`; };

  function field(o, v, i) {
    const a = `data-room="${i}" data-opt="${o.key}"`;
    if (o.type === "check") return `<label class="inline"><input type="checkbox" ${a} ${v ? "checked" : ""}> ${esc(o.label)}</label>`;
    if (o.type === "select") return `<label>${esc(o.label)} <select ${a}>${o.choices.map(c => `<option ${c === v ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>`;
    if (o.type === "multi") return `<label>${esc(o.label)}<br><select multiple size="${Math.min(5, o.choices.length)}" ${a}>${o.choices.map(c => `<option value="${esc(c)}" ${(v || []).includes(c) ? "selected" : ""}>${esc(words(c))}</option>`).join("")}</select></label>`;
    return `<label>${esc(o.label)} <input type="number" min="${o.min}" max="${o.max}" value="${v}" ${a} style="${inp};width:5em"></label>`;
  }
  const pick = (name, list, v) => `<select name="${name}">${Object.entries(list).map(([k, t]) => `<option value="${k}" ${String(v) === k ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
  function formHtml(b, o) {
    const p = b.plan, rooms = b.kind === "rooms" ? `
      ${h3("Rooms")}
      <div style="grid-column:1/-1">${(p.rooms || []).map((r, i) => `<div class="bot-card" style="margin:6px 0"><div class="bot-main"><div class="bot-title"><b>${esc(o.rooms[r.type].label)}</b></div><div style="${row};gap:14px">${o.rooms[r.type].options.map(x => field(x, r.options[x.key], i)).join("")}</div></div>
        <div class="bot-actions"><button class="action" type="button" data-act="again" data-i="${i}">One more</button><button class="action danger" type="button" data-act="drop" data-i="${i}">Remove</button></div></div>`).join("") || `<p class="muted">No rooms yet. Add the first one below.</p>`}</div>
      <div style="grid-column:1/-1;${row}"><label>Add a room <select class="bd-room">${Object.entries(o.rooms).map(([k, r]) => `<option value="${k}">${esc(r.label)}</option>`).join("")}</select></label><button class="button secondary" type="button" data-act="add-room">Add</button></div>
      ${h3("Spawnproofing")}
      <label>Keep mobs out with ${pick("proof", PROOF, p.proof)}</label><label>Light ${pick("lamp", Object.fromEntries(o.lamps.map(l => [l, words(l)])), p.lamp)}</label>
      <p class="muted" style="grid-column:1/-1;margin:0">Every spot inside, in the tunnels and on the roofs is checked before the bots start. This keeps out normal mobs. Mobs a server adds itself may follow other rules.</p>
      ${h3("Look")}
      <label>Where ${pick("site", SITES, p.site)}</label><label>Way in ${pick("entrance", DOORS, p.entrance)}</label>
      <label>Walls, floors and roofs<input name="wall" list="bd-walls" value="${esc(p.wall)}"></label><label>Tunnels<input name="tunnel" list="bd-walls" value="${esc(p.tunnel)}"></label>
      <label>Wood for fences ${pick("wood", Object.fromEntries(o.woods.map(w => [w, words(w)])), p.wood)}</label><label>Tunnel width ${pick("tunnelWidth", { 3: "3 wide", 1: "1 wide" }, p.tunnelWidth)}</label>
      <label>Space between rooms (blocks)<input name="gap" type="number" min="2" max="24" value="${p.gap}"></label><datalist id="bd-walls">${o.walls.map(w => `<option value="${w}">`).join("")}</datalist>` : b.kind === "file" ? `
      ${h3("Schematic")}<p class="muted" style="grid-column:1/-1;margin:0">${esc(b.file)}</p>
      <label class="inline" style="grid-column:1/-1"><input type="checkbox" name="proofFile" ${b.proofFile ? "checked" : ""}> <b>Add torches where mobs could spawn.</b> Switch this off for a mob farm.</label>` : `${h3("Lights for a place that stands already")}<p class="muted" style="grid-column:1/-1;margin:0">The bots only place torches here. They don't dig, and put no helper blocks down.</p>`;
    return `<form class="bot-form bd-form"><label>Name<input name="name" maxlength="40" value="${esc(b.name)}"></label><span></span>${rooms}
      ${h3("Place")}
      <label>${b.kind === "rooms" ? "The way in, where you'd stand in the doorway (x y z)" : "Lowest corner, north west (x y z)"}<input name="at" value="${esc(xyz(b.at))}" ${b.kind === "proof" ? "readonly" : ""}></label>
      ${b.kind === "proof" ? "<span></span>" : `<div style="${row}"><label>Bot <select class="bd-bot"></select></label><button class="action" type="button" data-act="here">Use where that bot stands</button></div>
      <label>${b.kind === "rooms" ? "From there the base goes" : "Turned"} ${pick("turn", Object.fromEntries(WAYS.map((w, i) => [i, b.kind === "rooms" ? w : i ? `${i * 90}° clockwise` : "As in the file"])), b.turn)}</label>
      <label class="inline"><input type="checkbox" name="clear" ${b.clear ? "checked" : ""}> Dig rock, dirt and wild plants out of the way</label>
      <label class="inline" style="grid-column:1/-1"><input type="checkbox" name="crops" ${b.crops ? "checked" : ""}> Dig up crops, sugar cane, cactus, pumpkins and melons there too</label>`}
      <p class="muted" style="grid-column:1/-1;margin:0">Bots dig and place only inside the build and right beside it. Blocks somebody placed there before are left alone and listed as in the way. A build that reaches into a farm or a protected area doesn't start.</p>
      ${b.kind === "proof" ? "" : `${h3("Materials")}
      <label class="inline" style="grid-column:1/-1"><input type="checkbox" name="useBooks" ${b.useBooks ? "checked" : ""}> <b>Books may be used up.</b> Crafting makes bookshelves, lecterns and enchanting tables out of them. When this is off, those have to be in storage already.</label>`}
      ${h3("Getting there")}
      <label>Command to the build<input name="returnCommand" maxlength="100" value="${esc(b.returnCommand)}" placeholder="/warp build, or empty"></label><label>Command to storage<input name="homeCommand" maxlength="100" value="${esc(b.homeCommand)}"></label>
      <label>Teleport warm-up (seconds)<input name="returnWaitSeconds" type="number" min="0" max="120" value="${b.returnWaitSeconds}"></label><label>Walks there by itself up to (blocks)<input name="walkMax" type="number" min="0" max="5000" value="${b.walkMax}"></label>
      <label class="inline" style="grid-column:1/-1"><input type="checkbox" name="bringBots" ${b.bringBots ? "checked" : ""}> <b>Bring the other bots in.</b> A bot without a command to the build sends /tpa to a bot that is there, which accepts it. One bot always stays at the build for that, so take the first one there yourself.</label>
      <p class="muted" style="grid-column:1/-1;margin:0">Don't give a bot a second /home for this. On many servers a plain /home then only shows a list, and its trips home stop working. A /warp is fine.</p>
      <div style="grid-column:1/-1;display:flex;gap:8px"><button class="button" type="submit">Save</button><button class="button secondary" type="button" data-act="delete">Delete build</button></div></form>`;
  }
  function read(f, b) {
    const e = f.elements, v = k => e[k]?.value, out = { name: v("name"), returnCommand: v("returnCommand"), homeCommand: v("homeCommand"), returnWaitSeconds: v("returnWaitSeconds"), walkMax: v("walkMax"), bringBots: e.bringBots.checked };
    if (b.kind !== "proof") Object.assign(out, { at: v("at").trim() || null, turn: Number(v("turn")), clear: e.clear.checked, crops: e.crops.checked, useBooks: e.useBooks.checked });
    if (b.kind === "file") out.proofFile = e.proofFile.checked;
    if (b.kind === "rooms") {
      const rooms = (b.plan.rooms || []).map(r => ({ type: r.type, options: { ...r.options } }));
      for (const el of f.querySelectorAll("[data-opt]")) { const r = rooms[el.dataset.room]; if (r) r.options[el.dataset.opt] = el.type === "checkbox" ? el.checked : el.multiple ? [...el.selectedOptions].map(x => x.value) : el.value; }
      out.plan = { rooms }; for (const k of ["proof", "lamp", "site", "entrance", "wall", "tunnel", "wood", "tunnelWidth", "gap"]) out.plan[k] = v(k);
    }
    return out;
  }
  const botLine = b => { const w = b.work; if (!b.build) return b.why ? `can't build: ${b.why}` : b.lends ? `busy with ${b.lends}, which waits while it builds` : "free"; const own = b.lends ? ` · ${b.lends} waits` : ""; if (b.paused) return `starts when its current request is done${own}`; if (!w) return b.status === "online" ? "starting" : "waiting to connect"; return [w.detail || w.status, `${num(w.placed)} placed`, w.dug && `${num(w.dug)} dug`].filter(Boolean).join(" · ") + own; };
  // What a build takes, shown before its first bots start.
  function beforeHtml(p) {
    const u = p.uses, list = (t, l, more = "") => l.length ? `<p style="margin:6px 0 0"><b>${t}</b> ${l.slice(0, 14).map(x => `${num(x.count)} ${esc(words(x.item))}`).join(", ")}${l.length > 14 ? ` and ${l.length - 14} more kinds` : ""}${more}</p>` : "";
    return `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>This build will use</b></div>
      ${list("From storage:", u.stock)}${list("Crafted:", u.craft)}${list("Used up for the crafting:", u.from)}${u.plan ? "" : `<p class="muted" style="margin:6px 0 0">What the crafting uses up isn't known here.</p>`}${list("Mined or smelted:", u.get)}${list("Only you can bring:", u.you)}
      ${u.books ? `<p style="margin:6px 0 0">${p.useBooks ? `<b>Up to ${num(u.books)} books get used up</b> for bookshelves, lecterns and enchanting tables.` : `Crafting would need up to ${num(u.books)} books for the bookshelves, lecterns and enchanting tables. It won't use any unless you tick "Books may be used up" under Materials.`}</p>` : ""}
      ${p.crops.length ? `<p style="margin:6px 0 0"><b>Crops in the way:</b> ${p.crops.map(x => `${num(x.count)} ${esc(words(x.item))}`).join(", ")}. ${p.digCrops ? "The bots will dig them up." : `The bots leave them alone, so those spots stay unfinished. To have them dug up, tick that under Place.`}</p>` : ""}
      ${p.seen ? "" : `<p class="muted" style="margin:6px 0 0">No bot can see all of that place now, so crops there may be missing here.${p.digCrops ? " They would be dug up." : " The bots leave crops alone."}</p>`}</div>
      <div class="bot-actions"><button class="button" type="button" data-act="start-now">Start now</button><button class="action" type="button" data-act="not-yet">Not yet</button></div></div>`;
  }
  function progressHtml(b) {
    if (b.done) { const r = b.result || {}; return `<p><b>Finished.</b> ${num(r.done)} blocks${r.unsafe === 0 ? ", and no spot in it is dark enough for normal mobs to spawn" : r.unsafe ? `. ${num(r.unsafe)} spots in it are still dark enough for mobs` : ""}.${r.stuck ? ` ${num(r.stuck)} spots are left for you:` : ""}</p>${(r.problems || []).map(p => `<p class="muted" style="margin:0">${num(p.count)} × ${esc(p.why)}</p>`).join("")}${r.leftover ? `<p class="muted" style="margin:0">${num(r.leftover)} helper blocks still stand because no bot could reach them${r.leftAt?.length ? `: ${r.leftAt.slice(0, 5).map(p => p.join(" ")).join(", ")}${r.leftAt.length > 5 ? " and more" : ""}` : ""}. Take them away yourself, or start a bot on it again to have it try once more.</p>` : ""}`; }
    const p = b.progress; if (!p) return b.size ? `<p class="muted">${num(b.size.blocks)} blocks, ${b.size.x} × ${b.size.z} and ${b.size.y} high.</p>` : "";
    return `<div style="height:10px;border-radius:6px;background:#1c2a21;overflow:hidden;margin:8px 0"><div style="height:100%;width:${p.percent}%;background:#5fbf7d"></div></div>
      <p class="muted" style="margin:0">${p.percent}% · ${num(p.done)} of ${num(p.total)} blocks · now: ${esc(p.phase)}${p.toClear ? ` · ${num(p.toClear)} blocks to dig out` : ""}${p.helpers ? ` · ${num(p.helpers)} helper blocks to take away` : ""}</p>
      ${b.leftover ? `<p style="margin:6px 0 0">${num(b.leftover)} helper blocks can't be reached and are left standing. <button class="action" type="button" data-act="retry">Try them again</button></p>` : ""}
      ${p.stuck ? `<p style="margin:6px 0 0">${num(p.stuck)} spots were skipped: ${p.problems.map(x => `${num(x.count)} × ${esc(x.why)}`).join(", ")} <button class="action" type="button" data-act="retry">Try them again</button></p>` : ""}
      ${b.waiting?.stuck?.length ? `<p style="margin:6px 0 0"><b>Only you can bring:</b> ${b.waiting.stuck.map(x => `${num(x.count)} ${esc(words(x.item))}${/books/.test(x.why) ? " (making it uses up books: allow that under Materials)" : ""}`).join(", ")}</p>` : ""}
      ${b.waiting?.coming?.length ? `<p class="muted" style="margin:6px 0 0">On the way: ${b.waiting.coming.slice(0, 8).map(x => `${num(x.count)} ${esc(words(x.item))}`).join(", ")}</p>` : ""}`;
  }
  function paint(canvas, l) {
    const px = Math.max(3, Math.min(14, Math.floor(Math.min(canvas.parentElement.clientWidth - 4, 760) / l.sx))), g = canvas.getContext("2d"); canvas.width = l.sx * px; canvas.height = l.sz * px; g.fillStyle = "#0c130f"; g.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < l.cells.length; i++) { const n = l.names[l.cells[i]]; if (!n) continue; g.fillStyle = n === "air" ? "#1b2620" : colorOf(n); g.fillRect((i % l.sx) * px, Math.floor(i / l.sx) * px, px - (px > 5 ? 1 : 0), px - (px > 5 ? 1 : 0)); }
    canvas.onmousemove = e => { const r = canvas.getBoundingClientRect(), x = Math.floor((e.clientX - r.left) / r.width * l.sx), z = Math.floor((e.clientY - r.top) / r.height * l.sz), n = l.names[l.cells[z * l.sx + x]]; canvas.title = n ? words(n) : ""; };
  }

  let timer = null;
  TorikUI.registerPage({
    id: "building", plugin: "building", title: "Base building", label: "Base building", scope: "global", section: "jobs",
    description: "Bots build spawnproof bases together, from ready-made rooms or a schematic.",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Base building</h2></div></div>
        <p class="muted">Pick rooms or add a schematic, set the place, tick as many bots as you like and start. They build together, fetch the materials themselves, and carry on after reconnects and restarts.</p>
        <p class="plugin-error bd-warn" hidden></p>
        <div class="bot-form" style="${row}"><label>Build <select id="bd-build"></select></label><button class="button secondary" type="button" data-act="new">New base</button><button class="button secondary" type="button" data-act="file">Add a schematic</button><input type="file" accept=".litematic,.schem,.nbt" class="bd-file" hidden><button class="button secondary" type="button" data-act="world">From the world</button></div>
        <div class="bot-form bd-world" hidden><p class="muted" style="grid-column:1/-1;margin:0">Two corners around something that stands already. Stand a bot close enough to see all of it.</p>
          <label>Corner 1 (x y z)<input class="bd-c1"></label><label>Corner 2 (x y z)<input class="bd-c2"></label><label>Bot <select class="bd-wbot"></select></label><span></span>
          <div style="grid-column:1/-1;${row}"><button class="button" type="button" data-act="copy">Copy it, to build it again elsewhere</button><button class="button secondary" type="button" data-act="light">Light it, so normal mobs can't spawn there</button></div></div>
        <p class="plugin-error bd-shut" hidden></p><div class="bd-now"></div><div class="bd-before"></div><div class="bd-bots"></div><div class="bd-formwrap"></div>
        <details class="bd-mat"><summary><b>Materials</b></summary><div class="bd-items"></div></details>
        <details class="bd-pic" open><summary><b>Plan, layer by layer</b></summary><div><label style="${row}">Layer <input type="range" class="bd-y" min="0" max="1" value="2" style="width:240px"> <span class="bd-yn"></span></label><canvas class="bd-canvas" style="max-width:100%;border-radius:8px;margin-top:8px"></canvas></div></details>`;
      let data = null, opts = null, shown = null, layerOf = "", ticked = new Set();
      const q = x => section.querySelector(x), sel = q("#bd-build"), form = () => q(".bd-form"), build = () => data?.builds.find(b => String(b.id) === sel.value), dirty = () => form()?.dataset.dirty === "1";
      const api = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/building${path}`, { method, body: JSON.stringify(body) }); return data; };
      const save = async () => { if (form() && dirty()) { await api(`/builds/${build().id}`, "PUT", read(form(), build())); shown = null; } };
      const noAsk = () => { q(".bd-before").innerHTML = ""; }, choose = id => { shown = null; noAsk(); draw(id); };
      sel.addEventListener("change", () => choose());
      section.addEventListener("input", e => { if (e.target.closest(".bd-form")) form().dataset.dirty = "1"; if (e.target.matches(".bd-y")) layer(true); if (e.target.dataset.tick) { const id = Number(e.target.dataset.tick); e.target.checked ? ticked.add(id) : ticked.delete(id); } });
      section.addEventListener("submit", async e => { e.preventDefault(); try { form().dataset.dirty = "1"; await save(); draw(); TorikUI.toast("Saved"); } catch (err) { TorikUI.toast(err.message); } });
      q(".bd-mat").addEventListener("toggle", () => items());
      q(".bd-file").addEventListener("change", async e => {
        const f = e.target.files[0]; e.target.value = ""; if (!f) return;
        try { TorikUI.toast("Reading the schematic"); const r = await fetch(`/api/building/files?name=${encodeURIComponent(f.name)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: f }), j = await r.json(); if (!r.ok) throw new Error(j.error); data = j; choose(j.result.id); TorikUI.toast("Schematic added"); } catch (err) { TorikUI.toast(err.message); }
      });
      section.addEventListener("click", async e => {
        const el = e.target.closest("[data-act]"); if (!el) return; e.preventDefault(); const act = el.dataset.act, b = build(); let done = "Done", go = null;
        const rooms = async change => { const v = read(form(), b); change(v.plan.rooms); await api(`/builds/${b.id}`, "PUT", v); shown = null; done = "Saved"; };
        try {
          if (act === "file") return q(".bd-file").click();
          if (act === "world") { q(".bd-world").hidden = !q(".bd-world").hidden; return; }
          if (act === "new") { go = (await api("/builds")).result.id; done = "New base added. Pick its rooms."; }
          else if (act === "add-room") await rooms(l => l.push({ type: q(".bd-room").value, options: {} }));
          else if (act === "again") await rooms(l => l.splice(Number(el.dataset.i), 0, JSON.parse(JSON.stringify(l[el.dataset.i]))));
          else if (act === "drop") await rooms(l => l.splice(Number(el.dataset.i), 1));
          else if (act === "here") { await save(); await api(`/builds/${b.id}/here`, "POST", { bot: Number(q(".bd-bot").value) }); shown = null; done = "Place set"; }
          else if (act === "delete") { if (!confirm(`Delete ${b.name}? What the bots built stays standing.`)) return; await api(`/builds/${b.id}`, "DELETE"); shown = null; done = "Deleted"; }
          else if (act === "not-yet") return noAsk();
          else if (act === "start" || act === "start-now") {
            await save(); if (!ticked.size) throw new Error("Tick at least one bot");
            if (act === "start") { const p = await TorikUI.api(`/api/building/builds/${b.id}/before`); if (!p.agreed && !p.closed) { q(".bd-before").innerHTML = beforeHtml(p); draw(); q(".bd-before").scrollIntoView({ block: "nearest" }); return; } }
            const r = (await api(`/builds/${b.id}/start`, "POST", { bots: [...ticked], agreed: act === "start-now" })).result; ticked.clear(); noAsk(); shown = null; done = `${r.started} ${r.started === 1 ? "bot" : "bots"} started${r.refused.length ? `. Not started: ${r.refused.join(", ")}` : ""}`; }
          else if (act === "stop-all") { await api(`/builds/${b.id}/stop`); done = "All bots stopped"; }
          else if (act === "stop") { await api(`/bots/${el.dataset.bot}/stop`); done = "Stopped"; }
          else if (act === "retry") { await api(`/builds/${b.id}/retry`); done = "They'll try those again"; }
          else if (act === "copy" || act === "light") { go = (await api("/copy", "POST", { bot: Number(q(".bd-wbot").value), corner1: q(".bd-c1").value, corner2: q(".bd-c2").value, mode: act === "light" ? "proof" : "copy", name: act === "light" ? "Lights" : "Copy" })).result.id; done = act === "light" ? "Lights planned. Tick bots and start." : "Copied. Set the place for the new one."; q(".bd-world").hidden = true; }
          document.activeElement?.blur?.(); go ? choose(go) : draw(); TorikUI.toast(done);
        } catch (err) { TorikUI.toast(err.message); }
      });
      async function layer(force) {
        const b = build(), y = q(".bd-y"); q(".bd-pic").hidden = !b?.size; if (!b?.size) return; y.max = b.size.y - 1; const k = `${b.id}:${y.value}:${JSON.stringify(b.plan)}:${b.turn}:${b.size.blocks}`; if (k === layerOf && !force) return; layerOf = k;
        try { const l = await TorikUI.api(`/api/building/builds/${b.id}/layer/${y.value}`); q(".bd-yn").textContent = `${l.y + 1} of ${l.sy}${l.entrance && l.y === l.entrance.y ? " (where you walk)" : ""}. North is up.`; paint(q(".bd-canvas"), l); } catch {}
      }
      async function items() {
        const b = build(); if (!b?.size || !q(".bd-mat").open) return;
        try { const r = await TorikUI.api(`/api/building/builds/${b.id}/materials`); q(".bd-items").innerHTML = `<table style="border-collapse:collapse;margin-top:8px"><thead><tr style="text-align:left"><th style="padding-right:24px">Item</th><th style="padding-right:24px">In the plan</th><th style="padding-right:24px">Still to place</th><th>In storage</th></tr></thead><tbody>${r.items.map(i => `<tr style="border-top:1px solid #26332b"><td style="padding:4px 24px 4px 0">${esc(words(i.item))}</td><td>${num(i.count)}</td><td>${num(i.left)}</td><td style="${i.stock != null && i.stock < i.left ? "color:#f0b46a" : ""}">${num(i.stock)}</td></tr>`).join("")}</tbody></table>`; } catch {}
      }
      function draw(want) {
        if (!data || !opts) return;
        const keep = want ? String(want) : sel.value; sel.innerHTML = data.builds.map(b => `<option value="${b.id}">${esc(b.name)}${b.done ? " · finished" : b.bots.length ? ` · ${b.bots.length} building` : ""}</option>`).join(""); sel.value = data.builds.some(b => String(b.id) === keep) ? keep : String(data.builds.at(-1)?.id ?? "");
        const b = build(), warn = [!data.plugins.storage && "The bots need a storage network, or chests on the Your chests page, to take materials from.", !data.plugins.crafting && "Without the Crafting plugin, crafted blocks have to be in storage already.", !data.plugins.gathering && "Without Gathering, raw materials have to be in storage already."].filter(Boolean);
        q(".bd-shut").hidden = !b?.closed; q(".bd-shut").textContent = b?.closed || ""; q(".bd-warn").hidden = !warn.length; q(".bd-warn").textContent = warn.join(" "); q(".bd-mat").hidden = !b?.size;
        const live = data.bots.filter(x => x.position), optsOf = live.map(x => `<option value="${x.id}">${esc(x.name)} (${xyz(x.position)})</option>`).join("") || `<option value="">No bot is in the game</option>`;
        for (const el of section.querySelectorAll(".bd-bot, .bd-wbot")) if (el !== document.activeElement) { const v = el.value; el.innerHTML = optsOf; if (live.some(x => String(x.id) === v)) el.value = v; }
        if (!b) { q(".bd-now").innerHTML = `<p class="muted">Nothing planned yet. Press New base to pick rooms, or add a schematic.</p>`; q(".bd-bots").innerHTML = q(".bd-formwrap").innerHTML = ""; q(".bd-pic").hidden = true; return; }
        const pr = b.proof; q(".bd-now").innerHTML = `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(b.name)}</b></div>${progressHtml(b)}
          ${pr && !b.done ? `<p class="muted" style="margin:6px 0 0">${pr.off ? (pr.unsafe ? `Mobs could spawn on ${num(pr.unsafe)} spots of this plan.` : "No normal mob can spawn in this plan.") : `Spawnproofing: ${num(pr.lights)} lights${pr.slabs ? ` and ${num(pr.slabs)} extra slabs` : ""} in the plan. ${pr.unsafe ? `${num(pr.unsafe)} spots stay open to mobs.` : "No spot is left where a normal mob can spawn."}`}</p>` : ""}${b.missing ? `<p style="margin:6px 0 0"><b>${esc(b.missing)}</b></p>` : ""}</div></div>`;
        if (!q(".bd-bots").contains(document.activeElement)) q(".bd-bots").innerHTML = `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>Bots</b></div>${data.bots.map(x => x.build === b.id ? `<div style="${row};align-items:center;margin:4px 0"><b>${esc(x.name)}</b> <span class="muted">${esc(botLine(x))}</span> <button class="action danger" type="button" data-act="stop" data-bot="${x.id}">Stop</button></div>`
          : `<label class="inline" style="display:block;margin:4px 0"><input type="checkbox" data-tick="${x.id}" ${ticked.has(x.id) ? "checked" : ""} ${x.why ? "disabled" : ""}> ${esc(x.name)} <span class="muted">${x.build ? `builds ${esc(data.builds.find(y => y.id === x.build)?.name)}` : esc(botLine(x))}</span></label>`).join("")}</div>
          <div class="bot-actions"><button class="button" type="button" data-act="start" ${b.missing || b.closed ? "disabled" : ""}>Start ticked bots</button>${b.bots.length ? `<button class="action danger" type="button" data-act="stop-all">Stop all</button>` : ""}</div></div>`;
        const key = `${b.id}`; if (shown !== key) { q(".bd-formwrap").innerHTML = formHtml(b, opts); shown = key; const el = q(".bd-bot"); if (el) el.innerHTML = optsOf; items(); }
        layer();
      }
      section._reload = async () => { try { opts = opts || await TorikUI.api("/api/building/options"); data = await TorikUI.api("/api/building"); draw(); } catch {} };
    },
    onShow(section) { section._reload(); clearInterval(timer); timer = setInterval(() => { if (section.hidden) return clearInterval(timer); section._reload(); }, 3000); }
  });

  let botTimer = null;
  TorikUI.registerPage({
    id: "building-bot", plugin: "building", title: "Base building", scope: "role", role: "building", roleLabel: "Building",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Base building</h2></div></div><div class="bd-one"></div><p class="muted">Rooms, place and materials: <a href="/building" style="color:#9fdcb0">Base building page</a>.</p>`;
      section.addEventListener("click", async e => { if (!e.target.closest("[data-bact]")) return; try { await TorikUI.api(`/api/building/bots/${section.dataset.bot}/stop`, { method: "POST", body: "{}" }); TorikUI.toast("Stopped"); section._refresh(); } catch (err) { TorikUI.toast(err.message); } });
    },
    onShow(section, { bot }) {
      section.dataset.bot = bot.id;
      section._refresh = () => TorikUI.api("/api/building").then(d => { const b = d.bots.find(x => String(x.id) === section.dataset.bot), p = d.builds.find(x => x.id === b?.build); section.querySelector(".bd-one").innerHTML = `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${p ? esc(p.name) : "Not building"}</b></div>${p ? progressHtml(p) : ""}<p class="muted">${b ? esc(botLine(b)) : ""}</p></div><div class="bot-actions">${p ? `<button class="action danger" type="button" data-bact="stop">Stop</button>` : ""}</div></div>`; }).catch(() => {});
      section._refresh(); clearInterval(botTimer); botTimer = setInterval(() => { if (section.hidden) return clearInterval(botTimer); section._refresh(); }, 3000);
    }
  });
})();
