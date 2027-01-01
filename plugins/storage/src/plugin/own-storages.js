// A base that is built by a crew on its own gets its own storage, without anybody setting it up
// (storage 1.29.0, core storages/index.js).
//
// - As soon as such a build has bots, there is a storage for it that is still empty. Its crew belongs
//   to it from then on, so none of them finds the main storage's chests.
// - When the storage room stands (Base building says so), its chests are entered with their roles: next to
//   the door two Drop-Off chests, one Bring-To and one Food chest, the rest Storage.
//   Since 1.29.15 it doesn't have to be finished: once it is shut, the chests that stand are used (ready), and the others come
//   in as they are placed. Until the dump chests by the door stand, the two nearest to it do that work.
//   A plan can also say itself which chest does what (Base building's compact room does, with a trash chest too).
// - One bot of the crew stops building and becomes the storage bot. It looks into every chest once; from
//   then on the crew takes materials there and drops its finds there.
// - If that bot is removed, another one of the crew takes over.
const EVERY_MS = 10000, ROOMS_MS = 30000;   // a big base has many rooms to list, so not every time
const pos = c => `${c.x},${c.y},${c.z}`;
const ask = (fn, or = null) => { try { return fn() ?? or; } catch { return or; } };

// Both halves of a double chest are listed on their own. They stand in rows along a wall (same height,
// same facing), so a row is cut into pairs. A chest that turns out different when it is opened is put
// right by the storage bot.
function pairs(chests) {
  const rows = new Map(), out = [], KEY = c => `${c.x},${c.y},${c.z}`;
  if (chests.length && chests.every(c => c.half)) {   // the plan says which half each one is
    const all = new Map(chests.map(c => [KEY(c), c])), right = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] };
    for (const c of chests) { if (c.half === "right") continue; const d = right[c.facing], o = c.half === "left" && d && all.get(KEY({ x: c.x + d[0], y: c.y, z: c.z + d[1] })), l = o ? [c, o].sort((a, b) => a.x - b.x || a.z - b.z) : [c]; out.push({ ...l[0], halves: l }); }
    return out;
  }
  for (const c of chests) {
    const alongX = c.facing === "north" || c.facing === "south" || (!c.facing && chests.some(o => o !== c && o.y === c.y && o.z === c.z && Math.abs(o.x - c.x) === 1));
    const key = alongX ? `x|${c.y}|${c.z}|${c.facing}|${c.name}` : `z|${c.y}|${c.x}|${c.facing}|${c.name}`;
    (rows.get(key) || rows.set(key, { axis: alongX ? "x" : "z", list: [] }).get(key)).list.push(c);
  }
  for (const { axis, list } of rows.values()) {
    list.sort((a, b) => a[axis] - b[axis]);
    for (let i = 0; i < list.length; i++) {
      const a = list[i], b = list[i + 1];
      if (b && /chest$/.test(a.name || "chest") && b[axis] - a[axis] === 1) { out.push({ ...a, halves: [a, b] }); i++; } else out.push({ ...a, halves: [a] });
    }
  }
  return out;
}
// Who does what: the chests nearest the door are used by everybody, so the crew needn't walk far.
function roles(list, door) {
  if (list.some(c => c.role)) return list.map(c => ({ ...c, role: c.role || "storage" }));
  const from = door || list[0], far = c => Math.min(...c.halves.map(h => Math.hypot(h.x - from.x, (h.y - from.y) * 1.5, h.z - from.z)));
  const sorted = [...list].sort((a, b) => far(a) - far(b) || a.y - b.y || a.x - b.x || a.z - b.z), n = sorted.length;
  const special = n >= 12 ? ["dropoff", "dropoff", "bringto", "food"] : n >= 6 ? ["dropoff", "bringto", "food"] : n >= 2 ? ["dropoff"] : [];
  return sorted.map((c, i) => ({ ...c, role: special[i] || "storage" }));
}

// The trash chest gets what is dug up in passing and piles up, beyond two double chests of each. The list is on the Trash & compacting page.
const NAMES = { dropoff: "Dump chest", bringto: "Output chest", food: "Food chest", trash: "Trash" }, KEEP = 64 * 108;
const PLENTY = ["cobblestone", "cobbled_deepslate", "stone", "deepslate", "dirt", "gravel", "andesite", "diorite", "granite", "tuff", "netherrack", "end_stone"];

function create({ storages, bots, shared, log = () => {} }) {
  const world = d => String(d || "").replace(/^minecraft:/, "").replace(/^the_/, "") || null;
  const label = b => String(b?.name || b?.title || "New base");
  const KEY = "own_rooms", PART = "own_part", MORE_MS = 10 * 60000, roomKey = r => Object.values(r.box || r.door || r.chests[0]).join(",");

  const setting = (st, key) => ask(() => JSON.parse(st.db.prepare("SELECT value FROM settings WHERE key=?").get(key).value));
  const save = (st, key, v) => st.db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, JSON.stringify(v));

  // Enters the chests of rooms that aren't entered yet. Which ones are is kept with the storage, so what is
  // changed by hand later stays, also after a restart. A second storage room only adds Storage chests.
  function enter(st, rooms) {
    // A room that isn't finished (ready: it is shut, and some of its chests stand) is entered bit by bit: which chests are in already is kept too (PART).
    const known = setting(st, KEY) || [], part = setting(st, PART) || {}, had = r => new Set(part[roomKey(r)]?.in || []), fresh = rooms.filter(r => { if (known.includes(roomKey(r))) return false; if (r.done) return true; const p = part[roomKey(r)], n = (r.standing || []).length - (p?.in.length || 0); return n > 0 && (!p || Date.now() - p.at > MORE_MS || n >= 24); }); if (!fresh.length) return 0;
    const add = st.db.prepare("INSERT OR IGNORE INTO chests(name,x,y,z,role,enabled,role_manual,block_type) VALUES(?,?,?,?,?,1,?,?)"), at = st.db.prepare("SELECT id FROM chests WHERE x=? AND y=? AND z=?");
    let n = 0;
    st.db.transaction(() => {
      for (const room of fresh) {
        const count = Object.fromEntries(Object.entries(NAMES).map(([k, v]) => [k, st.db.prepare("SELECT COUNT(*) AS n FROM chests WHERE name=? OR name LIKE ?").get(v, `${v} %`).n])), first = !st.db.prepare("SELECT 1 FROM chests WHERE role='dropoff' LIMIT 1").get();
        const list = roles(pairs(room.done ? room.chests : room.standing), room.door), old = had(room);
        // The dump chests by the door don't stand yet: the two nearest to it do that work, and go on doing it.
        if (first && !list.some(c => c.role === "dropoff")) { const d = room.door || list[0]; for (const c of [...list].filter(c => c.role === "storage").sort((a, b) => Math.hypot(a.x - d.x, a.y - d.y, a.z - d.z) - Math.hypot(b.x - d.x, b.y - d.y, b.z - d.z)).slice(0, list.length > 3 ? 2 : 1)) c.role = "dropoff"; }
        for (const c of list) {
          if (c.halves.some(h => old.has(pos(h)))) continue; if (c.halves.some(h => at.get(h.x, h.y, h.z))) continue;
          const kind = c.name || "chest", said = room.chests.some(x => x.role), role = c.role === "trash" ? "ignore" : first || said ? c.role : "storage", name = said && NAMES[c.role];
          n += add.run(name ? `${name}${(count[c.role] = (count[c.role] || 0) + 1) > 1 ? ` ${count[c.role]}` : ""}` : `Auto ${kind} ${c.x},${c.y},${c.z}`, c.x, c.y, c.z, role, role === "storage" ? 0 : 1, kind).changes;
          if (c.role === "trash" && !setting(st, "storage_trash")) save(st, "storage_trash", { enabled: true, method: "chest", chestId: at.get(c.x, c.y, c.z).id, rules: PLENTY.map((item, i) => ({ id: `plenty${i}`, match: "plain", name: item, group: null, fingerprint: null, label: item.replace(/_/g, " "), keep: KEEP })) });
        }
      }
      const parts = { ...part }; for (const r of fresh) if (r.done) delete parts[roomKey(r)]; else parts[roomKey(r)] = { at: Date.now(), in: r.standing.map(pos) };
      save(st, KEY, [...known, ...fresh.filter(r => r.done).map(roomKey)]); if (Object.keys({ ...part, ...parts }).length) save(st, PART, parts);
    })();
    return n;
  }
  // 1.29.18: only the new chests are looked into, and nothing is queued while a scan waits: that one reads them as well.
  // Before, every few chests that were built queued a full scan: nine at once, and the sorting waited behind them.
  function lookInto(st) { if (!st.queue.active("scan_all").some(t => t.status === "queued")) st.queue.enqueue("scan_all", { onlyNew: true }); }
  // The crew's bot that is best placed to look after the chests: online, in that world, nearest to the room.
  function choose(members, room) {
    const free = id => !Object.entries(shared().jobs || {}).some(([job, j]) => !["storage", "building"].includes(job) && ask(() => j.has(id), false));   // a job of its own stays
    const live = members.filter(free).map(id => ({ id, bot: ask(() => bots.live(id)) })).filter(x => x.bot?.entity && inWorld(x.bot, room.dimension));
    const p = room.door || room.chests?.[0] || room, d = x => away(x.bot, p);
    const full = x => (ask(() => x.bot.inventory.emptySlotCount(), 36) < 9 ? 1 : 0);   // with a full bag it couldn't sort anything
    return live.sort((a, b) => full(a) - full(b) || d(a) - d(b))[0]?.id ?? null;
  }

  // Its home so far is at the way in, which gets a door in the end. So it saves a new one inside the storage
  // room as soon as it stands there with nothing to do; after dying it is back at its chests.
  let homeAt = 0;
  async function settle(B, st, rooms) {
    const id = st.view.storageBotId(), bot = id != null && ask(() => bots.live(id)), p = bot?.entity?.position; if (!p || typeof B.crew.saveHome !== "function" || Date.now() < homeAt) return;
    if (Number(setting(st, "own_home")) === id || st.queue.anyBusy() || !bot.entity.onGround) return;
    if (!rooms.some(({ box: b }) => b && p.x > b.x1 + 1 && p.x < b.x2 && p.z > b.z1 + 1 && p.z < b.z2 && p.y >= b.y1 && p.y <= b.y2)) return;
    homeAt = Date.now() + 5 * 60000;   // when the server says no, not over and over
    let cut = false; const saved = await B.crew.saveHome(id, { interrupted: () => cut ||= st.queue.anyBusy() });
    if (!saved && cut) homeAt = Date.now() + 15000;   // a task came in between: soon again
    if (saved) { save(st, "own_home", id); log("info", `${bots.nameOf(id)} has its home in the storage room of ${st.rec.name} now`); }
  }

  // A bot that goes to another base leaves the storage of the one it was at, also when it looked after that: another bot of
  // that base takes over there (check). -> { ok, was: that storage's name, kept: it was its storage bot } or { ok: false, why }
  function free(botId, build = null) {
    const id = Number(botId), rec = storages.list().find(s => s.members.includes(id)); if (!rec || build != null && rec.build === build) return { ok: true, was: null };
    const kept = rec.storageBotId === id || rec.helpers.includes(id);
    try { storages.leave(id); } catch (e) { return { ok: false, why: `it looks after the storage of ${rec.name} and is busy with that right now. Try again in a minute, or give that work to another bot on the Storage page (choose ${rec.name} at the top)` }; }
    log("info", `${bots.nameOf(id)} left ${rec.name} for another base${kept ? ", so somebody else there takes over its storage" : ""}`); return { ok: true, was: rec.name, kept };
  }

  let roomsNow = null, roomsAt = 0;
  const away = (bot, p) => Math.hypot(bot.entity.position.x - p.x, bot.entity.position.y - p.y, bot.entity.position.z - p.z);
  const inWorld = (bot, dimension) => !dimension || world(bot.game?.dimension) === world(dimension);
  // Bots of a crew on its own that stand at this build.
  const around = rooms => { const room = rooms.find(r => (r.done || r.ready) && r.type === "storage"), p = room && (room.door || room.chests?.[0]); return !p ? [] : bots.ids().filter(id => { const bot = bots.live(id); return !!bot?.entity && ask(() => bot.torikAlone(), false) && storages.idOf(id) == null && inWorld(bot, room.dimension) && away(bot, p) < 96; }); };
  async function check() {
    const B = shared().building; if (typeof B?.crew !== "function" || typeof B.rooms !== "function") return;
    if (!roomsNow?.length || Date.now() - roomsAt > ROOMS_MS) { roomsNow = ask(() => B.rooms(), []) || []; roomsAt = Date.now(); }
    const byBuild = new Map(); for (const r of roomsNow) (byBuild.get(r.build) || byBuild.set(r.build, []).get(r.build)).push(r);
    for (const [build, rooms] of byBuild) {
      if (ask(() => shared().otherThreads?.build(build), false)) continue;   // the thread with that base's bots does it
      const crew = ask(() => B.crew(build)); if (!crew?.alone) continue;
      let id = storages.forBuild(build), ids = (crew.bots || []).map(b => Number(b?.id ?? b));
      if (!ids.length) ids = around(rooms);   // the build was finished before anybody looked; they join as they come online
      if (id == null) {
        if (!ids.length) continue;
        id = storages.make({ name: label(crew), dimension: crew.dimension || rooms[0].dimension, at: rooms[0].door || null, build });
      }
      for (const b of crew.bots?.length ? ids : []) if (storages.idOf(b) !== id && storages.isStorageBot(b)) free(b, build);   // join leaves another storage's own bot where it is
      storages.join(id, ids);
      const done = rooms.filter(r => r.type === "storage" && (r.done && r.chests?.length || r.ready)).sort((a, b) => !!b.done - !!a.done), room = done[0], st = storages.get(id); if (!room || !st) continue;
      const added = enter(st, done); if (added) { log("info", room.done ? `The storage room of ${st.rec.name} stands: ${added} chests entered` : `The storage room of ${st.rec.name} isn't finished, but ${added} more of its chests stand and are used from now on`); lookInto(st); }
      const now = storages.list().find(s => s.id === id);
      if (now.storageBotId == null) {
        const pick = choose(now.members, room); if (pick == null) continue;
        ask(() => B.crew.keepAlone?.(pick));
        if (ids.includes(pick) && !(await B.release?.(pick, `it looks after the storage of ${st.rec.name} now`)) && (ask(() => B.crew(build))?.bots || []).some(b => Number(b?.id ?? b) === pick)) continue;   // still building: next time
        storages.setStorageBot(id, pick);
        bots.notify(pick, `${bots.nameOf(pick)} is now the storage bot of ${st.rec.name}`, "info");
      }
      if (!now.ready) storages.setReady(id);
      await settle(B, st, done);
    }
  }
  let busy = false;
  const run = async (changed = false) => { if (changed) roomsNow = null; if (busy) return; busy = true; try { await check(); } catch (e) { log("warn", "Setting up a base's own storage failed; trying again", { error: e.message }); } finally { busy = false; } };
  return { run, check, enter, choose, free };
}
function install(ctx) {
  const live = new Map();
  ctx.bots.onConnect((bot, { id }) => { live.set(id, bot); bot.once?.("end", () => { if (live.get(id) === bot) live.delete(id); }); });
  const own = create({ storages: ctx.storages, shared: () => globalThis.TorikBotShared || {}, log: ctx.log,
    bots: { live: id => live.get(id), ids: () => [...live.keys()], notify: ctx.bots.notify, nameOf: id => ctx.bots.list().find(b => b.id === id)?.name || `Bot ${id}` } });
  (globalThis.TorikBotShared = globalThis.TorikBotShared || {}).ownStorages = { free: own.free };
  let told = false;
  const listen = () => { const B = globalThis.TorikBotShared?.building; if (!told && typeof B?.onRoomDone === "function") { told = true; B.onRoomDone(() => own.run(true)); } };
  listen(); ctx.schedule.every(EVERY_MS, () => { listen(); return own.run(); });
  return own;
}
module.exports = { install, create, pairs, roles };
