// Organize page for the storage bot: how full each Storage chest is, which
// category each chest holds, and buttons to sort existing chests.
(function () {
  let timer = null;
  const pretty = n => String(n).replace(/_/g, " ");

  function render(section, d) {
    const { esc } = TorikUI, s = d.summary;
    section.querySelector("#og-stats").innerHTML = [
      ["Labeled chests", s.labeled, `${s.doubles} double chests in total`],
      ["Unsorted chests", s.unsorted, s.unsorted ? "Sort storage chests empties these" : "everything is sorted"],
      ["Free chests", s.freeChests, "empty, no label yet"],
      ["Not scanned yet", s.unscanned, s.unscanned ? "scanned when you sort" : "bot knows every chest"]
    ].map(([k, v, sub]) => `<div class="stat"><span>${k}</span><strong>${v}</strong>${sub ? `<div class="muted" style="font-size:12px;margin-top:6px">${esc(sub)}</div>` : ""}</div>`).join("");
    renderOptions(section, d);
    if (d.containerTypes && !section.querySelector("#og-containers").dataset.saving) section.querySelector("#og-containers").innerHTML = Object.entries(d.containerLabels).map(([k, label]) =>
      `<label style="display:flex;gap:8px;align-items:center;margin:4px 0"><input type="checkbox" style="width:16px;height:16px;flex:none" data-kind="${k}" ${d.containerTypes[k] ? "checked" : ""} ${d.task ? "disabled" : ""}> ${TorikUI.esc(label)} <span class="muted">(${(d.containerCounts || {})[k] || 0} found)</span></label>`).join("");
    const t = d.task;
    section.querySelector("#og-task").textContent = t ? `Sort task #${t.id} is ${t.status}.` : "";
    const u = d.unreachable || [];
    section.querySelector("#og-unreachable").innerHTML = u.length ? `<p class="warn">The last sort couldn't reach ${u.length} chest(s) and left them out: ${u.map(x => esc(x.name)).join(", ")}. Clear a spot next to them (the bot needs to stand within about 4 blocks with a clear view) and sort again.</p>` : "";
    section.querySelector("#og-consolidate").disabled = !!t;
    const opt = section.querySelector("#og-optimise"); if (opt) opt.disabled = !!t;
    section.querySelector("#og-split").innerHTML = s.categories.length
      ? `<p>${s.categories.map(x => `<span class="pill online" style="display:inline-block;margin:0 6px 6px 0">${esc(x.name)} · ${x.chests} chest${x.chests === 1 ? "" : "s"}</span>`).join("")}</p>`
      : '<p class="muted">No labeled chests yet. Press Sort storage chests to start.</p>';
    section.querySelector("#og-chests").innerHTML = d.chests.length ? `<table><thead><tr><th>Chest</th><th>Label</th><th>Size</th><th>Used</th><th>Holds</th></tr></thead><tbody>${
      d.chests.sort((a, b) => (!a.category - !b.category) || (a.category || "").localeCompare(b.category || "") || a.id - b.id).map(c => {
        const size = c.slots ? (c.double ? "Double (54)" : `Single (${c.slots})`) : "?";
        const used = !c.scanned ? '<span class="muted">not scanned</span>' : c.empty ? '<span class="muted">empty</span>' : c.slots ? `${c.used}/${c.slots} slots` : `${c.used} slots`;
        const holds = c.types.slice(0, 6).map(x => `<span class="${!c.owns.includes(x.category) ? "warn" : ""}" title="${esc(x.category)}">${esc(pretty(x.name))} ×${x.count}</span>`).join(", ") + (c.types.length > 6 ? `, +${c.types.length - 6} more` : "");
        const reserved = c.empty && c.homes.length ? `<span class="muted">reserved for ${esc(c.homes.join(", "))}</span>` : "";
        const cat = c.category ? `${esc(c.category)}${c.outOfPlace ? ' <span class="warn">· has other items</span>' : ""}` : c.empty ? '<span class="muted">free</span>' : c.scanned ? '<span class="warn">Unsorted</span>' : '<span class="muted">—</span>';
        return `<tr><td>${esc(c.name)}<div class="muted" style="font-size:11px">${c.x}, ${c.y}, ${c.z}</div></td><td>${cat}</td><td>${size}</td><td>${used}</td><td>${holds || reserved}</td></tr>`;
      }).join("")}</tbody></table>` : '<p class="muted">No Storage chests yet. Use Discover &amp; Scan Base.</p>';
  }
  // Sorting options: switches saved as soon as they change.
  function renderOptions(section, d) {
    const box = section.querySelector("#og-options");
    if (!d.options || box.contains(document.activeElement) && document.activeElement.type === "checkbox" && box.dataset.saving) return;
    const { esc } = TorikUI, o = d.options;
    box.innerHTML = Object.entries(d.optionLabels).map(([k, label]) => {
      const off = k !== "perItem" && o.perItem;
      return `<label class="inline" style="display:flex;gap:8px;align-items:center;margin:6px 0;${off ? "opacity:.5" : ""}"><input type="checkbox" style="width:16px;height:16px;flex:none" data-opt="${k}" ${o[k] ? "checked" : ""} ${d.task || off ? "disabled" : ""}> ${esc(label)}</label>`;
    }).join("") + (o.perItem ? '<p class="muted" style="font-size:12px">With one item type per chest on, the other options have no effect.</p>' : "");
  }
  async function load(section) {
    try { render(section, await TorikUI.api("/api/organize")); } catch (e) { section.querySelector("#og-task").textContent = e.message; }
  }
  async function post(section, path, done) {
    try { const r = await TorikUI.api(path, { method: "POST", body: "{}" }); TorikUI.toast(r.message || done); load(section); }
    catch (e) { TorikUI.toast(e.message); }
  }

  // Also put the button where people look for sorting: Item Storage quick controls
  // and Chest Manager (both are core pages, so add it once the page is built).
  function addShortcuts() {
    const sort = async () => {
      try { const r = await TorikUI.api("/api/organize/consolidate", { method: "POST", body: "{}" }); TorikUI.toast(r.message || "Sort queued"); }
      catch (e) { TorikUI.toast(e.message); }
    };
    const make = cls => { const b = document.createElement("button"); b.className = cls; b.type = "button"; b.textContent = "Sort storage chests"; b.title = "Group similar items into the same Storage chests (see the Organize page)"; b.onclick = sort; return b; };
    const quick = document.getElementById("storage-sort");
    if (quick && !document.getElementById("storage-organize-sort")) { const b = make("button"); b.id = "storage-organize-sort"; quick.after(b); }
    const sortAll = document.getElementById("sort-all");
    if (sortAll && !document.getElementById("chests-organize-sort")) { const b = make("button"); b.id = "chests-organize-sort"; sortAll.after(b); }
  }
  // Speed is one setting for every bot now (Settings → General → Bot speed); this is a pointer.
  function addSpeedSetting() {
    const page = document.querySelector('#settings [data-plugin="storage"]') || document.getElementById("settings");
    if (!page || document.getElementById("og-speed")) return;
    const box = document.createElement("div");
    box.id = "og-speed";
    box.innerHTML = `<h3>Storage bot speed</h3><p class="muted">Speed is set for every bot in <a href="/general">Settings → General → Bot speed</a> (Vanilla or Fast, which adjusts itself).</p>`;
    page.prepend(box);
  }
  // Drop-Off handling (A/B test): classic (pre-1.8.1) or new.
  function addClickModeSetting() {
    const page = document.querySelector('#settings [data-plugin="storage"]') || document.getElementById("settings");
    if (!page || document.getElementById("og-clickmode")) return;
    const box = document.createElement("div");
    box.innerHTML = `<h3>Drop-Off handling</h3>
        <div id="og-clickmode" style="display:grid;gap:6px;margin-bottom:10px">
          <label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="og-clickmode" value="classic" style="width:16px;height:16px;flex:none;margin-top:2px"> <span><b>Classic</b> (default): how it worked before 1.8.1. It takes stacks with normal clicks, leaves for Storage as soon as its inventory has no free slot, and makes up to 4 trips per Drop-Off chest.</span></label>
          <label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="og-clickmode" value="modern" style="width:16px;height:16px;flex:none;margin-top:2px"> <span><b>New</b>: fills its inventory or empties the Drop-Off chest before leaving (up to 50 trips), takes stacks with shift-clicks, and tries to fix cursor problems on its own.</span></label>
        </div>`;
    page.prepend(box);
    const sync = async () => { try { const r = await TorikUI.api("/api/organize/click-mode"); for (const i of box.querySelectorAll('[name="og-clickmode"]')) i.checked = i.value === r.mode; } catch {} };
    box.onchange = async e => {
      if (e.target.name !== "og-clickmode") return;
      try { const r = await TorikUI.api("/api/organize/click-mode", { method: "PUT", body: JSON.stringify({ mode: e.target.value }) }); TorikUI.toast(r.message); }
      catch (err) { TorikUI.toast(err.message); } finally { sync(); }
    };
    sync();
    new MutationObserver(() => { if (!document.getElementById("settings").hidden) sync(); }).observe(document.getElementById("settings"), { attributes: true, attributeFilter: ["hidden"] });
  }
  // Unpack filled shulker boxes from Drop-Off chests (off by default).
  function addUnpackSetting() {
    const page = document.querySelector('#settings [data-plugin="storage"]') || document.getElementById("settings");
    if (!page || document.getElementById("og-unpack")) return;
    const box = document.createElement("div");
    box.innerHTML = `<h3>Shulker boxes in Drop-Off chests</h3>
        <label style="display:flex;gap:8px;align-items:flex-start;margin-bottom:10px"><input type="checkbox" id="og-unpack" style="width:16px;height:16px;flex:none;margin-top:2px"> <span><b>Unpack shulker boxes</b> (off by default): when a shulker box in a Drop-Off chest has items in it, the bot places it next to itself on a plain block, takes everything out, breaks the empty box and picks it up. The items are sorted as usual and the empty box goes to a Shulkers &amp; containers chest. Needs free space next to the Drop-Off chest and permission to place and break blocks there. If anything fails, the boxes are stored packed.</span></label>`;
    page.prepend(box);
    const input = box.querySelector("#og-unpack");
    const sync = async () => { try { const r = await TorikUI.api("/api/organize/unpack-shulkers"); input.checked = !!r.enabled; } catch {} };
    input.onchange = async () => {
      try { const r = await TorikUI.api("/api/organize/unpack-shulkers", { method: "PUT", body: JSON.stringify({ enabled: input.checked }) }); TorikUI.toast(r.message); }
      catch (err) { TorikUI.toast(err.message); } finally { sync(); }
    };
    sync();
    new MutationObserver(() => { if (!document.getElementById("settings").hidden) sync(); }).observe(document.getElementById("settings"), { attributes: true, attributeFilter: ["hidden"] });
  }
  // Food chest refill (1.25.0): keep the Food-role chests stocked from Storage.
  function addFoodChestSetting() {
    const page = document.querySelector('#settings [data-plugin="storage"]') || document.getElementById("settings");
    if (!page || document.getElementById("og-foodchest")) return;
    const box = document.createElement("div");
    box.id = "og-foodchest";
    const num = (n, label, min, max) => `<label style="display:flex;gap:8px;align-items:center">${label} <input name="${n}" type="number" min="${min}" max="${max}" style="width:90px"></label>`;
    box.innerHTML = `<h3>Food chest refill</h3>
        <label style="display:flex;gap:8px;align-items:flex-start;margin-bottom:6px"><input type="checkbox" name="enabled" style="width:16px;height:16px;flex:none;margin-top:2px"> <span><b>Keep the Food chests stocked</b> (on by default): every few minutes the storage bot checks the chests with the Food role (the ones Auto eat sends bots to). When one holds less than the low mark, it brings food from Storage until it reaches the fill mark. It takes the allowed food Storage has the most of (Auto eat's food list, never golden apples).</span></label>
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:6px">${num("min", "Refill below", 0, 3456)}${num("fill", "Fill up to", 1, 3456)}${num("checkMinutes", "Check every (minutes)", 1, 120)}</div>
        <p class="muted" id="og-foodchest-state" style="font-size:12px"></p>
        <p><button class="button secondary" type="button" id="og-foodchest-run">Refill now</button></p>`;
    page.prepend(box);
    const f = n => box.querySelector(`[name="${n}"]`);
    const sync = async () => {
      try {
        const r = await TorikUI.api("/api/food-chest");
        if (!box.contains(document.activeElement)) { f("enabled").checked = !!r.enabled; for (const n of ["min", "fill", "checkMinutes"]) f(n).value = r[n]; }
        const ch = (r.chests || []).map(c => `${c.name} (${c.x}, ${c.y}, ${c.z}): ${c.food == null ? "not looked in yet" : `${c.food} food`}`).join("; ") || "No chest has the Food role yet (Chest Manager).";
        box.querySelector("#og-foodchest-state").textContent = `${ch}${r.task ? ` · Refill #${r.task.id} is ${r.task.status}` : ""}${r.last ? ` · Last: ${r.last.message}` : ""}`;
      } catch {}
    };
    const save = async () => {
      try { const r = await TorikUI.api("/api/food-chest", { method: "PUT", body: JSON.stringify({ enabled: f("enabled").checked, min: Number(f("min").value), fill: Number(f("fill").value), checkMinutes: Number(f("checkMinutes").value) }) }); TorikUI.toast(r.message); }
      catch (err) { TorikUI.toast(err.message); } finally { sync(); }
    };
    box.onchange = e => { if (e.target.name) save(); };
    box.querySelector("#og-foodchest-run").onclick = async () => { try { const r = await TorikUI.api("/api/food-chest/run", { method: "POST", body: "{}" }); TorikUI.toast(r.message); } catch (err) { TorikUI.toast(err.message); } finally { sync(); } };
    sync();
    new MutationObserver(() => { if (!document.getElementById("settings").hidden) sync(); }).observe(document.getElementById("settings"), { attributes: true, attributeFilter: ["hidden"] });
  }
  // Item Storage (core page): say how many of an item are packed in shulker boxes.
  function addShulkerLines() {
    const orig = window.itemLines;
    if (typeof orig !== "function" || orig.__shulker) return;
    const wrapped = i => { const a = orig(i); const n = Number(i?.in_shulkers) || 0; if (n) a.push(`${n.toLocaleString()} packed in shulker boxes`); return a; };
    wrapped.__shulker = true; window.itemLines = wrapped;
  }
  const start = () => { addShortcuts(); addSpeedSetting(); addClickModeSetting(); addUnpackSetting(); addFoodChestSetting(); addShulkerLines(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();

  TorikUI.registerPage({
    id: "organize", plugin: "storage", title: "Organize", scope: "role", role: "storage",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">STORAGE</p><h2>Organize</h2></div>
          <div><button class="button secondary" id="og-doubles">Fix double chests</button> <button class="button secondary" id="og-optimise" title="Move every group into the chests closest to the Drop-Off chests">Optimise storage</button> <button class="button" id="og-consolidate">Sort storage chests</button></div></div>
        <p class="muted">Every sorted chest has a label: the group it holds (stone &amp; building, wood, ores, redstone, food, tools…).
          <b>Sort storage chests</b> takes one unsorted chest at a time and empties it: each item goes to a labeled chest of its group
          (next to the same or similarly named items), or into an empty chest that gets labeled for that group. Then it moves on to the next chest
          until none are unsorted. Items shown in yellow don't belong where they are. New drop-off items go to chests with a matching label.
          <b>Fix double chests</b> joins chests saved as two halves.</p>
        <p class="warn" id="og-task"></p><div id="og-unreachable"></div>
        <div class="stats" id="og-stats"></div>
        <h3>Containers used for Storage</h3>
        <p class="muted">Untick a kind to stop the bot from storing items in it or taking items from it. Its items stay where they are. Drop-Off and other roles aren't affected, and all kinds are on by default.</p>
        <div id="og-containers" style="display:grid;gap:2px;margin-bottom:10px"></div>
        <h3>Sorting options</h3>
        <p class="muted">All off by default. Each one splits the groups into smaller ones. When you change one, chest labels update right away, and the next <b>Sort storage chests</b> moves the items to match.</p>
        <div id="og-options" style="display:grid;gap:2px;margin-bottom:10px"></div>
        <h3>Labels</h3><div id="og-split"></div>
        <h3>Storage chests</h3><div class="table-wrap" id="og-chests"></div>`;
      section.querySelector("#og-consolidate").onclick = () => post(section, "/api/organize/consolidate", "Sort queued");
      section.querySelector("#og-optimise").onclick = () => { if (confirm("Optimise storage?\n\nEvery group gets the chests closest to the Drop-Off chests (biggest groups first), and the bot moves items to match. With many chests this can take a long time. You can cancel it like any task.")) post(section, "/api/organize/optimise", "Optimise queued"); };
      section.querySelector("#og-containers").onchange = async e => {
        const k = e.target.dataset?.kind; if (!k) return;
        const box = section.querySelector("#og-containers"); box.dataset.saving = "1";
        try { const r = await TorikUI.api("/api/organize/containers", { method: "PUT", body: JSON.stringify({ [k]: e.target.checked }) }); TorikUI.toast(r.message); }
        catch (err) { TorikUI.toast(err.message); e.target.checked = !e.target.checked; }
        finally { delete box.dataset.saving; load(section); }
      };
      section.querySelector("#og-options").onchange = async e => {
        const k = e.target.dataset?.opt; if (!k) return;
        const box = section.querySelector("#og-options"); box.dataset.saving = "1";
        try { const r = await TorikUI.api("/api/organize/options", { method: "PUT", body: JSON.stringify({ [k]: e.target.checked }) }); TorikUI.toast(r.message); }
        catch (err) { TorikUI.toast(err.message); e.target.checked = !e.target.checked; }
        finally { delete box.dataset.saving; load(section); }
      };
      section.querySelector("#og-doubles").onclick = () => post(section, "/api/organize/fix-doubles", "Checked");
    },
    onShow(section) {
      load(section); clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) { clearInterval(timer); timer = null; } else load(section); }, 5000);
    }
  });
  // ---- Trash & compacting (storage 1.22.0) ----
  let upTimer = null, upData = null, upPick = null, upShowAll = false, upBusy = false;
  function ruleText(r) { return r.match === "plain" ? `Every plain ${pretty(r.name)}` : r.match === "group" ? `All ${r.label}` : `Only this exact ${r.label}`; }
  function upRender(section, d) {
    const { esc } = TorikUI; upData = d;
    const t = d.trash, c = d.compact;
    const q = sel => section.querySelector(sel);
    if (!q("#up-trash-box").contains(document.activeElement)) {
      q("#up-trash-on").checked = !!t.enabled;
      for (const r of section.querySelectorAll('[name="up-method"]')) r.checked = r.value === t.method;
      q("#up-command").value = t.command || "/trash";
      q("#up-chest").innerHTML = `<option value="">Automatic: a chest named "Trash"</option>` + d.chests.map(x => `<option value="${x.id}" ${t.chestId === x.id ? "selected" : ""}>${esc(x.name)} · ${x.x}, ${x.y}, ${x.z}</option>`).join("");
    }
    q("#up-chest-found").innerHTML = t.method === "command" ? `The bot types <b>${esc(t.command)}</b> and puts the items in the window that opens.` : d.trashChest ? `Trash chest: <b>${esc(d.trashChest.name)}</b> at ${d.trashChest.x}, ${d.trashChest.y}, ${d.trashChest.z}` : '<span class="warn">No Trash chest yet. Name a chest "Trash" with an anvil and scan it (Chest Manager), or pick one above.</span>';
    const plan = new Map(d.trashPlan.map(p => [p.id, p]));
    q("#up-rules").innerHTML = t.rules.length ? `<table><thead><tr><th>Items</th><th>Keep</th><th>In storage</th><th>Over the limit</th><th>Sell</th><th></th></tr></thead><tbody>${t.rules.map(r => {
      const p = plan.get(r.id) || { total: 0, inBoxes: 0, excess: 0 };
      return `<tr><td>${esc(ruleText(r))}</td><td><input type="number" min="0" value="${r.keep}" data-keep="${esc(r.id)}" style="width:90px"></td><td>${p.total.toLocaleString()}${p.inBoxes ? `<div class="muted" style="font-size:11px">${p.inBoxes.toLocaleString()} in shulker boxes</div>` : ""}</td><td>${p.excess ? `<span class="warn">${p.excess.toLocaleString()}</span>` : '<span class="muted">0</span>'}</td><td>${r.match === "plain" ? `<input type="checkbox" data-sell="${esc(r.id)}" ${r.sell ? "checked" : ""} title="Sell it with the sell command instead of trashing it" style="width:16px;height:16px">` : '<span class="muted">-</span>'}</td><td><button class="button secondary" data-del="${esc(r.id)}">Remove</button></td></tr>`;
    }).join("")}</tbody></table>` : '<p class="muted">No trash rules yet. Search for an item below to add one.</p>';
    if (!q("#up-compact-box").contains(document.activeElement)) {
      q("#up-compact-on").checked = !!c.enabled;
      q("#up-sx").value = c.spot?.x ?? ""; q("#up-sy").value = c.spot?.y ?? ""; q("#up-sz").value = c.spot?.z ?? "";
    }
    q("#up-rule").textContent = `When one kind of item lies loose in Storage as ${d.rule.threshold} stacks or more, the bot packs ${d.rule.box} stacks into an empty shulker box from storage and keeps the rest loose (at least ${d.rule.keep} stacks) so they stay quick to take.`;
    q("#up-empty-n").textContent = d.emptyBoxes;
    q("#up-empty-warn").innerHTML = d.emptyBoxes > (c.keepEmpty || 0) ? "" : ' <span class="warn">(put more empty boxes in storage, or nothing gets packed)</span>';
    if (document.activeElement !== q("#up-keep-empty")) q("#up-keep-empty").value = c.keepEmpty ?? 1;
    q("#up-wanted").innerHTML = d.compactPlan.length ? `<table><thead><tr><th>Item</th><th>Loose stacks</th><th>Boxes to pack</th><th></th></tr></thead><tbody>${d.compactPlan.map(g => `<tr><td>${esc(g.label)}</td><td>${g.stacks}</td><td>${g.boxes}</td><td><button class="button secondary" data-exclude="${esc(g.key)}" data-label="${esc(g.label)}">Never compact</button></td></tr>`).join("")}</tbody></table>` : '<p class="muted">Nothing has 30 stacks loose right now.</p>';
    q("#up-excluded").innerHTML = c.exclude.length ? c.exclude.map(x => `<span class="pill" style="display:inline-block;margin:0 6px 6px 0">${esc(x.label)} <button class="button secondary" style="padding:0 6px" data-unexclude="${esc(x.key)}">×</button></span>`).join("") : '<span class="muted">none</span>';
    q("#up-boxes").innerHTML = d.boxes.length ? `<table><thead><tr><th>Packed item</th><th>Amount</th><th>Box</th><th>Chest</th></tr></thead><tbody>${d.boxes.map(b => `<tr><td>${b.icon ? `<img src="${esc(b.icon)}" alt="" style="width:20px;height:20px;vertical-align:middle;margin-right:6px" onerror="this.hidden=true">` : ""}${esc(b.item)}</td><td>${b.total.toLocaleString()} <span class="muted">(${b.stacks} stacks)</span></td><td>${esc(pretty(b.box || "shulker box"))}</td><td>${esc(b.chest)} <span class="muted">${b.x}, ${b.y}, ${b.z}</span></td></tr>`).join("")}</tbody></table>` : '<p class="muted">No packed shulker boxes yet.</p>';
    // Last 5 trash trips; the totals per item only after "Show all" (the owner, 2026-12-16).
    const ts = d.trashStats || { total: 0, items: {}, recent: [] }, all = Object.entries(ts.items || {}).sort((a, b) => b[1] - a[1]), recent = (ts.recent || []).slice(0, 5);
    const when = at => { try { return new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch { return ""; } };
    q("#up-stats").innerHTML = `Trashed so far: <b>${Number(ts.total || 0).toLocaleString()}</b> items${ts.since ? ` <span class="muted">since ${esc(new Date(ts.since).toLocaleDateString())}</span>` : ""}` +
      (recent.length ? `<div class="muted" style="font-size:12px;margin-top:4px">Last trashed: ${recent.map(r => `${esc(r.label)} ×${Number(r.n).toLocaleString()} <span style="opacity:.7">(${esc(when(r.at))})</span>`).join(" · ")}</div>` : "") +
      (all.length ? ` <button class="button secondary" id="up-stats-all" style="margin-top:4px">${upShowAll ? "Hide totals" : `Show all (${all.length} items)`}</button>` +
        (upShowAll ? `<div class="muted" style="font-size:12px;margin-top:4px">${all.map(([n, c]) => `${esc(n)}: ${c.toLocaleString()}`).join(" · ")}</div>` : "") : "");
    const ss = d.sellStats || { total: 0, money: 0, items: {} }, sold = Object.entries(ss.items || {}).sort((a, b) => b[1].money - a[1].money || b[1].n - a[1].n);
    q("#up-sell-stats").innerHTML = ss.total ? `Sold so far: <b>${Number(ss.total).toLocaleString()}</b> items${ss.money ? ` for <b>${Number(ss.money).toLocaleString()}</b>` : ""}<div class="muted" style="font-size:12px;margin-top:4px">${sold.slice(0, 20).map(([n, x]) => `${esc(n)}: ${Number(x.n).toLocaleString()}${x.money ? ` for ${Number(x.money).toLocaleString()}` : ""}`).join(" · ")}</div>` : "";
    if (document.activeElement !== q("#up-sell-command")) q("#up-sell-command").value = t.sellCommand || "/sell hand";
    q("#up-task").textContent = d.task ? `Trash & compacting task #${d.task.id} is ${d.task.status}.` : "";
  }
  // One load at a time: a slow answer never stacks up more requests (one more runs after it).
  let upAgain = false;
  async function upLoad(section) {
    if (upBusy) { upAgain = true; return; } upBusy = true;
    try { upRender(section, await TorikUI.api("/api/storage-upkeep")); }
    catch (e) { section.querySelector("#up-task").textContent = e.message; }
    finally { upBusy = false; if (upAgain) { upAgain = false; upLoad(section); } }
  }
  async function upSave(section, what, body, msg) {
    try { const r = await TorikUI.api(`/api/storage-upkeep/${what}`, { method: "PUT", body: JSON.stringify(body) }); TorikUI.toast(msg || r.message); }
    catch (e) { TorikUI.toast(e.message); } finally { upLoad(section); }
  }
  TorikUI.registerPage({
    id: "storage-upkeep", plugin: "storage", title: "Trash & compacting", scope: "role", role: "storage",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">STORAGE</p><h2>Trash &amp; compacting</h2></div>
          <div><button class="button" id="up-run">Run now</button></div></div>
        <p class="muted">The storage bot checks once a minute while it has nothing else to do. Items are only ever taken from Storage chests, and its hand food never moves.</p>
        <p class="warn" id="up-task"></p>
        <div id="up-trash-box">
          <h3>Trash</h3>
          <label style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" id="up-trash-on" style="width:16px;height:16px;flex:none"> <b>Trash items over their limit</b></label>
          <div style="display:grid;gap:6px;margin:8px 0">
            <label style="display:flex;gap:8px;align-items:center"><input type="radio" name="up-method" value="chest" style="width:16px;height:16px;flex:none"> Put them in the Trash chest <select id="up-chest" style="max-width:340px"></select></label>
            <label style="display:flex;gap:8px;align-items:center"><input type="radio" name="up-method" value="command" style="width:16px;height:16px;flex:none"> Type a command and put them in its window <input id="up-command" style="width:120px" value="/trash"> <button class="button secondary" id="up-command-save">Save</button></label>
          </div>
          <p class="muted" id="up-chest-found"></p>
          <p id="up-stats"></p>
          <p id="up-sell-stats"></p>
          <p class="muted">Rules with <b>Sell</b> ticked are sold with <input id="up-sell-command" style="width:120px" value="/sell hand"> <button class="button secondary" id="up-sell-save">Save</button> instead of trashed, one stack in the hand at a time. Only for plain items: named, enchanted and exact items can't be sold. What the server doesn't buy goes back into Storage.</p>
          <div class="table-wrap" id="up-rules"></div>
          <h4>Add a rule</h4>
          <input id="up-search" placeholder="Search stored items (e.g. stone)" style="max-width:320px"> <span class="muted">then pick one</span>
          <div id="up-results" style="display:flex;flex-wrap:wrap;gap:6px;margin:8px 0"></div>
          <div id="up-picked" hidden style="margin:8px 0;display:flex;gap:8px;align-items:center;flex-wrap:wrap"></div>
        </div>
        <div id="up-compact-box">
          <h3>Shulker compacting</h3>
          <label style="display:flex;gap:8px;align-items:center;margin:6px 0"><input type="checkbox" id="up-compact-on" style="width:16px;height:16px;flex:none"> <b>Pack big piles into shulker boxes</b></label>
          <p class="muted" id="up-rule"></p>
          <p class="muted">One box only ever holds one kind of item: the same item for things that stack, and for armour and tools the same item with the same name (27 diamond chestplates named "bone" share a box). Packed items still show on Item Storage and count for crafting and kits. When a request needs more than the loose items, the bot unpacks a box and leaves those items loose until they reach 30 stacks again. A request for 27 stacks or more is delivered in the packed boxes.</p>
          <p>Empty shulker boxes in storage: <b id="up-empty-n">0</b><span id="up-empty-warn"></span>. Always leave <input id="up-keep-empty" type="number" min="0" style="width:70px"> empty for kits and other jobs.</p>
          <p class="muted">Shulker work spot (optional): where the bot puts a box down to fill or empty it. Leave empty to use any free block next to the bot. <input id="up-sx" placeholder="x" style="width:70px"> <input id="up-sy" placeholder="y" style="width:70px"> <input id="up-sz" placeholder="z" style="width:70px"> <button class="button secondary" id="up-spot-save">Save spot</button> <button class="button secondary" id="up-spot-clear">Clear</button></p>
          <h4>Would be packed now</h4><div class="table-wrap" id="up-wanted"></div>
          <h4>Never compact</h4><div id="up-excluded"></div>
        </div>
        <h3>Packed shulker boxes</h3><div class="table-wrap" id="up-boxes"></div>`;
      const q = sel => section.querySelector(sel);
      q("#up-run").onclick = async () => { try { const r = await TorikUI.api("/api/storage-upkeep/run", { method: "POST", body: "{}" }); TorikUI.toast(r.message); upLoad(section); } catch (e) { TorikUI.toast(e.message); } };
      q("#up-trash-on").onchange = e => upSave(section, "trash", { enabled: e.target.checked });
      q("#up-compact-on").onchange = e => upSave(section, "compact", { enabled: e.target.checked });
      section.onchange = e => { if (e.target.name === "up-method") upSave(section, "trash", { method: e.target.value }); if (e.target.id === "up-chest") upSave(section, "trash", { chestId: e.target.value || null });
        if (e.target.id === "up-keep-empty") upSave(section, "compact", { keepEmpty: Number(e.target.value) });
        if (e.target.dataset?.sell) upSave(section, "trash", { rules: upData.trash.rules.map(r => r.id === e.target.dataset.sell ? { ...r, sell: e.target.checked } : r) }, e.target.checked ? "This item is sold now" : "This item is trashed now");
        if (e.target.dataset?.keep) { const rules = upData.trash.rules.map(r => r.id === e.target.dataset.keep ? { ...r, keep: Number(e.target.value) } : r); upSave(section, "trash", { rules }, "Limit saved"); } };
      q("#up-sell-save").onclick = () => upSave(section, "trash", { sellCommand: q("#up-sell-command").value });
      q("#up-command-save").onclick = () => upSave(section, "trash", { command: q("#up-command").value });
      q("#up-spot-save").onclick = () => upSave(section, "compact", { spot: { x: q("#up-sx").value, y: q("#up-sy").value, z: q("#up-sz").value } });
      q("#up-spot-clear").onclick = () => upSave(section, "compact", { spot: null });
      section.onclick = e => {
        const b = e.target.closest("button"); if (!b || !upData) return;
        if (b.dataset.del) upSave(section, "trash", { rules: upData.trash.rules.filter(r => r.id !== b.dataset.del) }, "Rule removed");
        if (b.dataset.exclude) upSave(section, "compact", { exclude: [...upData.compact.exclude, { key: b.dataset.exclude, label: b.dataset.label }] });
        if (b.dataset.unexclude) upSave(section, "compact", { exclude: upData.compact.exclude.filter(x => x.key !== b.dataset.unexclude) });
        if (b.dataset.pick) pick(b.dataset.pick);
        if (b.id === "up-stats-all") { upShowAll = !upShowAll; upRender(section, upData); }
        if (b.id === "up-add" && upPick) {
          const m = q("#up-match").value, keep = Number(q("#up-keep").value);
          const r = { match: m, name: upPick.name, group: upPick.group, fingerprint: upPick.fingerprint, keep, label: m === "group" ? upPick.groupLabel : upPick.displayName };
          upSave(section, "trash", { rules: [...upData.trash.rules, r] }, "Rule added"); q("#up-picked").hidden = true; upPick = null;
        }
      };
      let st = null;
      q("#up-search").oninput = () => { clearTimeout(st); st = setTimeout(async () => {
        const term = q("#up-search").value.trim(); if (!term) { q("#up-results").innerHTML = ""; return; }
        try { const r = await TorikUI.api(`/api/items?q=${encodeURIComponent(term)}&pageSize=24`);
          q("#up-results").innerHTML = r.items.map(i => `<button class="button secondary" data-pick="${TorikUI.esc(i.fingerprint)}" title="${TorikUI.esc(i.item_name)}">${TorikUI.esc(i.display_name)} <span class="muted">×${Number(i.total).toLocaleString()}</span></button>`).join("") || '<span class="muted">nothing stored matches</span>';
        } catch (e) { TorikUI.toast(e.message); } }, 250); };
      async function pick(f) {
        try {
          const it = upPick = await TorikUI.api(`/api/storage-upkeep/item/${encodeURIComponent(f)}`), esc = TorikUI.esc;
          const opts = [];
          if (it.plain) opts.push(["plain", `Every plain ${pretty(it.name)}`]);
          if (it.group && !it.group.startsWith("fp:") && !it.group.startsWith("plain:")) opts.push(["group", `All ${it.groupLabel}`]);
          opts.push(["exact", `Only this exact ${it.displayName}`]);
          const box = q("#up-picked"); box.hidden = false;
          box.innerHTML = `<b>${esc(it.displayName)}</b> <select id="up-match">${opts.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("")}</select> keep <input id="up-keep" type="number" min="0" value="${(it.stackSize || 64) * 10}" style="width:90px"> <span class="muted">and trash the rest (0 = trash all)</span> <button class="button" id="up-add">Add rule</button>`;
        } catch (e) { TorikUI.toast(e.message); }
      }
    },
    onShow(section) {
      upLoad(section); clearInterval(upTimer);
      upTimer = setInterval(() => { if (section.hidden) { clearInterval(upTimer); upTimer = null; } else upLoad(section); }, 15000);
    }
  });
})();
