// The Get plugins page: every plugin that can be had, from the zips that came with the program (library.js) and
// from the website (store.js), with what it needs, what it works best with, and the newest version this core runs.
const { newer } = require("./library");
const { atLeast } = require("./store");
const fail = (status, message) => Object.assign(new Error(message), { status });

// put(zip, { name, version }) puts a new plugin's files in place, putAside(...) keeps an update of one that is there
// for the next start; waiting(name) is that update's version. onAdded(name): a plugin that wasn't there before.
function create({ library, store, core, put, putAside, waiting, onAdded = () => {}, onPut = () => {} }) {
  let working = null;
  function find(name) {
    const inside = library.entry(name), online = store.list?.plugins.find(p => p.name === name) || null;
    const runs = online && online.apiVersion === 1 && atLeast(core, online.minCore),
      // When the website didn't answer just now, the copy that came along can still be had.
      best = runs && !(inside && store.status().error) && (!inside || newer(online.version, inside.version)) ? online : inside;
    // texts: the website's are the newest. blocked: only a newer TorikBot can use the newest version.
    return inside || online ? { name, best, online: best === online && !!online, texts: online || inside, blocked: online && !runs && (!inside || newer(online.version, inside.version)) ? online.minApp || online.minCore : null } : null;
  }
  const names = () => [...new Set([...(store.list?.plugins || []), ...library.list()].map(p => p.name))];
  const links = l => (l || []).map(x => typeof x === "string" ? { name: x, title: library.entry(x)?.title || x, why: "" } : x);
  const have = name => waiting(name) || library.versionOf(name);
  function list() {
    return names().map(find).map(({ name, best, online, texts, blocked }) => {
      const now = have(name);
      return { name, title: texts.title, group: texts.group || "", summary: texts.summary || texts.description || "", about: texts.about || "", needs: links(texts.needs), recommends: links(texts.recommends),
        version: best?.version || null, online, installed: library.versionOf(name), waiting: waiting(name), removing: library.removing(name), update: !!now && !!best && newer(best.version, now), blocked };
    }).sort((a, b) => a.title < b.title ? -1 : 1);
  }
  // The asked plugins with everything they can't work without, those first; without the ones that are there already.
  function plan(asked) {
    const out = [], seen = new Set();
    (function walk(list, first) {
      for (const name of list) {
        if (seen.has(name)) continue; seen.add(name);
        const f = find(name); if (!f) throw fail(404, `There is no plugin called ${name}`);
        walk(links((f.best || f.texts).needs).map(n => n.name), false);
        const now = have(name);
        if (now && !(first && f.best && newer(f.best.version, now))) { if (library.removing(name)) out.push({ name, keep: true }); continue; }
        if (!f.best) throw fail(409, `${f.texts.title} needs TorikBot ${f.blocked} or newer. Update TorikBot first`);
        out.push({ name, p: f.best, online: f.online, isNew: !now });
      }
    })(asked, true);
    return out;
  }
  // Everything is downloaded and checked before the first file is put in place.
  function install(asked) {
    if (!Array.isArray(asked) || !asked.length || asked.some(n => typeof n !== "string")) return Promise.reject(fail(400, "Choose a plugin"));
    if (working) return Promise.reject(fail(409, "Other plugins are being added right now. Try again in a moment"));
    return working = (async () => {
      const steps = plan(asked);
      for (const s of steps) if (!s.keep) try { s.zip = s.online ? await store.download(s.p) : library.zipOf(s.p); } catch (e) { throw fail(e.status || 502, `${s.p.title}: ${e.message}. Nothing was changed`); }
      const added = [], updated = [];
      for (const s of steps) {
        library.keep(s.name);
        if (s.keep) continue;
        (s.isNew ? put : putAside)(s.zip, { name: s.name, version: s.p.version });
        (s.isNew ? added : updated).push(s.name); if (s.isNew) onAdded(s.name); onPut(s.name);
      }
      return { added, updated };
    })().finally(() => { working = null; });
  }
  return { list, install };
}
module.exports = { create };
