// One-click copying for the dashboard, and the Errors page's helpers.
// Loaded before plugin scripts, so plugin pages can use window.TorikCopy:
//   TorikCopy.copy(text)                  copy text (works on plain http too)
//   TorikCopy.button(text, label?)        HTML for a small Copy button
//   TorikCopy.errorsButton({plugin, bot}) HTML for "Copy errors" (only that plugin/bot)
//   TorikCopy.copyErrors({plugin, bot})   copy recent errors for that plugin/bot now
// Elements with class plugin-error, warn, core-fail, copyable (or data-copy-text)
// and console/log/task rows also get a floating Copy button on hover. It lives
// outside the page, so the page redrawing every few seconds doesn't break it.
(function () {
  "use strict";
  const escAttr = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function note(msg) {
    const t = document.getElementById("toast");
    if (!t) return;
    t.textContent = msg; t.classList.add("show");
    clearTimeout(note.timer); note.timer = setTimeout(() => t.classList.remove("show"), 1800);
  }

  // navigator.clipboard needs https (or localhost). On http://LAN-IP it is
  // missing, so fall back to a hidden textarea and execCommand("copy").
  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
    document.body.appendChild(ta);
    const sel = document.getSelection(), old = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    if (old && sel) { sel.removeAllRanges(); sel.addRange(old); }
    return ok;
  }
  async function copy(text, { quiet = false } = {}) {
    text = String(text ?? "");
    let ok = false;
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = false; }
    }
    if (!ok) ok = fallbackCopy(text);
    if (!ok) { showManual(text); return false; }
    if (!quiet) note(text.includes("\n") ? `Copied ${text.split("\n").length} lines` : "Copied");
    return true;
  }
  // Last resort (very old browsers): a box with the text selected.
  function showManual(text) {
    let d = document.getElementById("copy-manual");
    if (!d) {
      d = document.createElement("div"); d.id = "copy-manual"; d.className = "copy-manual";
      d.innerHTML = '<div class="copy-manual-box"><b>Press Ctrl+C to copy</b><textarea readonly></textarea><button type="button" class="button secondary">Close</button></div>';
      d.querySelector("button").onclick = () => d.remove();
      document.body.appendChild(d);
    }
    const ta = d.querySelector("textarea"); ta.value = text; ta.focus(); ta.select();
  }

  const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>';
  // Texts behind buttons, kept out of the HTML so long errors stay intact.
  const store = new Map(); let storeSeq = 0;
  function keep(text) { const k = "c" + (++storeSeq); store.set(k, text); if (store.size > 3000) store.delete(store.keys().next().value); return k; }
  function button(text, label = "", cls = "") {
    return `<button type="button" class="copy-btn ${escAttr(cls)}" data-copy-key="${keep(String(text ?? ""))}" title="Copy">${ICON}${label ? `<span>${escAttr(label)}</span>` : ""}</button>`;
  }

  // ---- Errors (server: GET /api/errors?bot=&plugin=&level=) ----
  function fmtTime(iso) { const d = new Date(iso); return isNaN(d) ? String(iso || "") : d.toLocaleString(); }
  function formatEntry(e) {
    const tags = [e.plugin || "core", e.botName].filter(Boolean).join(" · ");
    const head = `[${fmtTime(e.last)}] ${String(e.level || "").toUpperCase()} (${tags})${e.count > 1 ? ` x${e.count}` : ""}: ${e.message}`;
    return e.details ? `${head}\n${String(e.details).split("\n").map(l => "    " + l).join("\n")}` : head;
  }
  function formatEntries(list, scope) {
    const lines = list.slice().reverse().map(formatEntry);
    const title = `TorikBot errors${scope ? ` (${scope})` : ""}, ${list.length} entr${list.length === 1 ? "y" : "ies"}, copied ${new Date().toLocaleString()}`;
    return [title, ...lines].join("\n");
  }
  function query(o = {}) {
    const q = new URLSearchParams();
    for (const k of ["bot", "plugin", "level"]) if (o[k] != null && o[k] !== "") q.set(k, o[k]);
    return q.toString();
  }
  async function fetchErrors(o = {}) {
    const r = await fetch("/api/errors?" + query(o));
    if (!r.ok) throw new Error("Could not load errors");
    return r.json();
  }
  function scopeLabel(o, data) {
    const bot = o.bot != null && o.bot !== "" ? (data?.bots || []).find(b => String(b.id) === String(o.bot))?.name || `bot ${o.bot}` : "";
    return [o.plugin, bot].filter(Boolean).join(", ");
  }
  async function copyErrors(o = {}) {
    try {
      const data = await fetchErrors(o);
      if (!data.entries.length) { note("No recent errors for this" + (o.plugin || o.bot != null ? "" : " dashboard")); return false; }
      return copy(formatEntries(data.entries, scopeLabel(o, data)));
    } catch (e) { note(e.message); return false; }
  }
  function errorsButton(o = {}, label = "Copy errors") {
    const q = query(o);
    return `<span class="copy-errors"><button type="button" class="copy-btn" data-copy-errors="${escAttr(q)}" title="Copy recent errors${o.plugin ? " from " + escAttr(o.plugin) : ""}${o.bot != null ? " for this bot" : ""}">${ICON}<span>${escAttr(label)}</span></button><a href="/errors${q ? "?" + escAttr(q) : ""}" class="copy-errors-link">View</a></span>`;
  }

  // ---- Clicks (delegated: work for HTML drawn by any page or plugin) ----
  document.addEventListener("click", ev => {
    const b = ev.target.closest && ev.target.closest("[data-copy-key],[data-copy-errors],button[data-copy-text]");
    if (!b) return;
    ev.preventDefault(); ev.stopPropagation();
    if (b.dataset.copyErrors != null) {
      const o = Object.fromEntries(new URLSearchParams(b.dataset.copyErrors));
      copyErrors(o);
    } else {
      const text = b.dataset.copyKey ? store.get(b.dataset.copyKey) : b.dataset.copyText;
      copy(text ?? "").then(ok => { if (ok) { b.classList.add("copied"); setTimeout(() => b.classList.remove("copied"), 900); } });
    }
  }, true);

  // ---- Floating Copy button on error/status text ----
  const HOVER = ".plugin-error,.warn,.core-fail,.copyable,[data-copy-text],.console-line,#logs-list .log,#tasks-list .task,#bot-control-detail,.err-text,.mf-warn,[data-plugin-page] .bot-main,[data-plugin-page] tbody tr";
  let float = null, target = null, text = "", hideTimer = null;
  function textOf(el) {
    if (el.dataset.copyText) return el.dataset.copyText;
    const clone = el.cloneNode(true);
    clone.querySelectorAll("button,.copy-btn,select,input,svg").forEach(n => n.remove());
    return (clone.innerText || clone.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
  }
  function placeFloat() {
    if (!float || !target || !target.isConnected) return;
    const r = target.getBoundingClientRect();
    float.style.top = Math.max(4, r.top + 2) + "px";
    float.style.left = Math.min(window.innerWidth - 34, r.right - 30) + "px";
  }
  function showFloat(el) {
    const t = textOf(el);
    if (!t) return;
    if (!float) {
      float = document.createElement("button");
      float.type = "button"; float.id = "copy-float"; float.className = "copy-btn copy-float"; float.title = "Copy this text"; float.innerHTML = ICON;
      float.addEventListener("click", ev => { ev.preventDefault(); ev.stopPropagation(); copy(text).then(ok => { if (ok) { float.classList.add("copied"); setTimeout(() => float && float.classList.remove("copied"), 900); } }); });
      float.addEventListener("mouseenter", () => clearTimeout(hideTimer));
      float.addEventListener("mouseleave", () => scheduleHide());
      document.body.appendChild(float);
    }
    clearTimeout(hideTimer);
    target = el; text = t;
    float.hidden = false; placeFloat();
  }
  function scheduleHide() { clearTimeout(hideTimer); hideTimer = setTimeout(() => { if (float) float.hidden = true; target = null; }, 700); }
  document.addEventListener("mouseover", ev => {
    if (!ev.target.closest || ev.target.closest("#copy-float")) return;
    const el = ev.target.closest(HOVER);
    if (el && !el.closest("#errors-list")) showFloat(el);
    else if (target) scheduleHide();
  });
  window.addEventListener("scroll", () => placeFloat(), true);
  window.addEventListener("resize", () => placeFloat());

  window.TorikCopy = { copy, button, errorsButton, copyErrors, fetchErrors, formatEntry, formatEntries, query, scopeLabel, note };
})();
