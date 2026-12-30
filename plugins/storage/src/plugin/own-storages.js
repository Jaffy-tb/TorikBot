// A base that is built by a crew on its own gets its own storage, without anybody setting it up
// (storage 1.29.0, core storages/index.js).
//
// - As soon as such a build has bots, there is a storage for it that is still empty. Its crew belongs
//   to it from then on, so none of them finds the main storage's chests.
// - When the storage room stands (Base building says so), its chests are entered with their roles: next to
//   the door two Drop-Off chests, one Bring-To and one Food chest, the rest Storage.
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
  const KEY = "own_rooms", roomKey = r => Object.values(r.box || r.door || r.chests[0]).join(",");

  const setting = (st, key) => ask(() => JSON.parse(st.db.prepare("SELECT value FROM settings WHERE key=?").get(key).value));
  const save = (st, key, v) => st.db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, JSON.stringify(v));

  // Enters the chests of rooms that aren't entered yet. Which ones are is kept with the storage, so what is
  // changed by hand later stays, also after a restart. A second storage room only adds Storage chests.
  function enter(st, rooms) {
    const known = setting(st, KEY) || [], fresh = rooms.filter(r => !known.includes(roomKey(r))); if (!fresh.length) return 0;
    const add = st.db.prepare("INSERT OR IGNORE INTO chests(name,x,y,z,role,enabled,role_manual,block_type) VALUES(?,?,?,?,?,1,?,?)"), at = st.db.prepare("SELECT id FROM chests WHERE x=? AND y=? AND z=?");
    let n = 0;
    st.db.transaction(() => {
      for (const room of fresh) {
        const count = Object.fromEntries(Object.entries(NAMES).map(([k, v]) => [k, st.db.prepare("SELECT COUNT(*) AS n FROM chests WHERE name=? OR name LIKE ?").get(v, `${v} %`).n])), first = !st.db.prepare("SELECT 1 FROM chests WHERE role='dropoff' LIMIT 1").get();
        for (const c of roles(pairs(room.chests), room.door)) {
          if (c.halves.some(h => at.get(h.x, h.y, h.z))) continue;
          const kind = c.name || "chest", said = room.chests.some(x => x.role), role = c.role === "trash" ? "ignore" : first || said ? c.role : "storage", name = said && NAMES[c.role];
          n += add.run(name ? `${name}${(count[c.role] = (count[c.role] || 0) + 1) > 1 ? ` ${count[c.role]}` : ""}` : `Auto ${kind} ${c.x},${c.y},${c.z}`, c.x, c.y, c.z, role, role === "storage" ? 0 : 1, kind).changes;
          if (c.role === "trash" && !setting(st, "storage_trash")) save(st, "storage_trash", { enabled: true, method: "chest", chestId: at.get(c.x, c.y, c.z).id, rules: PLENTY.map((item, i) => ({ id: `plenty${i}`, match: "plain", name: item, group: null, fingerprint: null, label: item.replace(/_/g, " "), keep: KEEP })) });
        }
      }
      save(st, KEY, [...known, ...fresh.map(roomKey)]);
    })();
    return n;
  }
  // The crew's bot that is best placed to look after the chests: online, in that world, nearest to the room.
  function choose(members, room) {
    const free = id => !Object.entries(shared().jobs || {}).some(([job, j]) => !["storage", "building"].includes(job) && ask(() => j.has(id), false));   // a job of its own stays
    const live = members.filter(free).map(id => ({ id, bot: ask(() => bots.live(id)) })).filter(x => x.bot?.entity && inWorld(x.bot, room.dimension));
    const p = room.door || room.chests?.[0] || room, d = x => away(x.bot, p);
    return live.sort((a, b) => d(a) - d(b))[0]?.id ?? null;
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

  let roomsNow = null, roomsAt = 0;
  const away = (bot, p) => Math.hypot(bot.entity.position.x - p.x, bot.entity.position.y - p.y, bot.entity.position.z - p.z);
  const inWorld = (bot, dimension) => !dimension || world(bot.game?.dimension) === world(dimension);
  // Bots of a crew on its own that stand at this build.
  const around = rooms => { const room = rooms.find(r => r.done && r.type === "storage"), p = room && (room.door || room.chests?.[0]); return !p ? [] : bots.ids().filter(id => { const bot = bots.live(id); return !!bot?.entity && ask(() => bot.torikAlone(), false) && storages.idOf(id) == null && inWorld(bot, room.dimension) && away(bot, p) < 96; }); };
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
      storages.join(id, ids);
      const done = rooms.filter(r => r.type === "storage" && r.done && r.chests?.length), room = done[0], st = storages.get(id); if (!room || !st) continue;
      const added = enter(st, done); if (added) { log("info", `The storage room of ${st.rec.name} stands: ${added} chests entered`); st.queue.enqueue("scan_all", {}); }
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
  return { run, check, enter, choose };
}
function install(ctx) {
  const live = new Map();
  ctx.bots.onConnect((bot, { id }) => { live.set(id, bot); bot.once?.("end", () => { if (live.get(id) === bot) live.delete(id); }); });
  const own = create({ storages: ctx.storages, shared: () => globalThis.TorikBotShared || {}, log: ctx.log,
    bots: { live: id => live.get(id), ids: () => [...live.keys()], notify: ctx.bots.notify, nameOf: id => ctx.bots.list().find(b => b.id === id)?.name || `Bot ${id}` } });
  let told = false;
  const listen = () => { const B = globalThis.TorikBotShared?.building; if (!told && typeof B?.onRoomDone === "function") { told = true; B.onRoomDone(() => own.run(true)); } };
  listen(); ctx.schedule.every(EVERY_MS, () => { listen(); return own.run(); });
  return own;
}
module.exports = { install, create, pairs, roles };
