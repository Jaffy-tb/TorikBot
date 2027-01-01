// TorikBot Combat & safety. For every bot: Kill Aura with Defend, Player escape, Flight, NoFall,
// Auto Totem and Auto Armor; hiding when someone traces the connection; running away when hurt
// at home; getting gear back after a death. Everything is per bot (Utility -> Combat & safety).
// Other plugins use it through TorikBotShared.combat (README.md).
const { createSaved } = require("./src/saved");
const { createHomes } = require("./src/home");
const { createOverrides } = require("./src/overrides");
const { createGuard } = require("./src/guard");
const { createWatch } = require("./src/flee");
const { countKits, spotOf } = require("./src/kitbox");
const { armorPlan } = require("./src/wearing");
const { DEFAULTS } = require("./src/fields");
const items = require("./src/items");
const creatures = require("./src/creatures");
const lib = require("./src/core-lib");
const NAMES_MS = 1000, TRUSTED_MS = 10000;
let closeAll = () => {};

function init(ctx) {
  const teleport = lib("teleport");   // says so when core is too old
  if (!teleport?.teleportStill) throw new Error("this plugin needs TorikBot core rc.27 or newer");
  const shared = () => globalThis.TorikBotShared ||= {};
  // Out in the wild for its job: gathering (its own list or a request) or building.
  const gathers = id => { try { return !!shared().jobs?.gathering?.has?.(id) || !!shared().gathering?.onRequest?.(id) || !!shared().jobs?.building?.has?.(id); } catch { return false; } };
  const saved = createSaved(ctx.db, { gathers }), homes = createHomes(saved), overrides = createOverrides();
  const guards = new Map();           // bot id -> guard of its connection
  const fail = (status, message) => Object.assign(new Error(message), { status });

  // ---- who is who, for all bots together ----
  let own = new Set(), ownAt = 0, trusted = new Set(), trustedAt = 0;
  const who = {
    own(name) {
      if (Date.now() - ownAt >= NAMES_MS) {
        ownAt = Date.now(); own = new Set();
        for (const b of ctx.bots.list()) if (b.username) own.add(String(b.username).toLowerCase());
        for (const g of guards.values()) if (g.bot.username) own.add(String(g.bot.username).toLowerCase());
      }
      return own.has(String(name).toLowerCase());
    },
    trusted(name) {
      if (Date.now() - trustedAt >= TRUSTED_MS) { trustedAt = Date.now(); trusted = new Set(saved.rows("SELECT name FROM trusted_players").map(r => String(r.name).toLowerCase())); }
      return trusted.has(String(name).toLowerCase());
    },
    // A server plugin can show villagers as players. Nobody means those.
    villager(bot, e) { try { return !!lib("trade").villagers.isRealisticVillager(bot, e); } catch { return false; } }
  };
  const world = { ctx, saved, gathers, homes, overrides, who, shared, watch: createWatch(), claims: new Map() };

  ctx.bots.onConnect((bot, { id, name }) => {
    guards.get(id)?.close();
    const guard = createGuard({ bot, id, name, world });
    guards.set(id, guard); ownAt = 0;
    bot.once("end", () => { guard.close(); if (guards.get(id) === guard) guards.delete(id); });
  });

  // Whichever bot closes the finished kits chest, what it holds is remembered.
  const stopWatching = watchKitsChest();
  function watchKitsChest() {
    let containers; try { containers = lib("containers"); } catch { return () => {}; }
    return containers.on("closed", e => {
      const kits = saved.table("kits_config"), chest = kits.output === "chest" && spotOf(kits.outputChest);
      if (!chest || Math.abs(e.pos.x - chest.x) > 1 || e.pos.y !== chest.y || Math.abs(e.pos.z - chest.z) > 1) return;
      const same = p => p.x === chest.x && p.y === chest.y && p.z === chest.z;
      if (!same(e.pos) && !lib("open").halves(e.bot, chest).some(b => b.position.x === e.pos.x && b.position.z === e.pos.z)) return;
      saved.write("combat_kits_seen", countKits(e.items, e.bot.registry));
    });
  }

  // ---- for other plugins ----
  const of = id => guards.get(Number(id)) || null;
  const ask = (id, fn, otherwise) => { try { const g = of(id); return g ? fn(g) : otherwise; } catch { return otherwise; } };
  const again = id => ask(id, g => { g.refresh(); }, null);
  const api = {
    isFighting: id => ask(id, g => g.aura.isFighting(), false),
    isEscaping: id => ask(id, g => g.escape.isEscaping(), false),
    isFlying: id => ask(id, g => !!g.options.flight, false),
    isNearHome: id => ask(id, g => saved.options(id).homeSafe && g.nearHome(), false),
    isRescuing: id => ask(id, g => g.rescue.active(), false),
    isSteering: id => ask(id, g => g.rescue.steers(), false),   // moves the bot by itself right now
    isResting: id => ask(id, g => g.atBase(), false),
    isHiding: id => !!saved.hiding.get(id),
    isFleeing: id => !!saved.fleeing.get(id),
    isRegearing: id => ask(id, g => g.gear.active(), false),
    // For Auto eat, with a bot that starves in the middle of a job: the job waits while fn runs, and goes on
    // where it was. null when the bot is held already (it runs, hides, gets its gear): that goes first, also
    // when it starts meanwhile, and then what fn does fails.
    holdFor: async (id, fn) => {
      const g = of(id); if (!g || g.closed || !g.bot.entity || g.bot.torikHold) return null;
      g.hold.gate(); g.hold.take("food"); if (g.hold.top() !== "food") { g.hold.drop("food"); return null; }
      const token = { over: false };
      try { return await g.hold.asHolder("food", fn, token); } finally { token.over = true; g.hold.drop("food"); }
    },
    // Is NoFall looking after this bot's falls right now, and how: "packet", "bucket", "both" or null (core's catch.js keeps out then).
    noFall: id => ask(id, g => g.options.noFall && !g.options.flight ? g.options.noFallMode : null, null),
    knowsWings: true,   // NoFall and Kill Aura leave a bot alone that glides with an elytra (core/src/bot/elytra)
    regearOn: id => saved.options(id).regear,
    takeFinishedSword: async (id, options) => { const g = of(id); return g ? g.gear.finishedSword(options) : false; },
    guards: true,       // knows auraWard, auraFriends and auraPlayers: "attackers" (Bodyguard)
    // It hurt the one a bot guards: fair game for a while, as if it had hurt the bot.
    markAttacker: entity => { creatures.attacked(entity); },
    setOverride(id, owner, patch) { overrides.set(Number(id), owner, patch); again(id); return true; },
    clearOverride(id, owner) { overrides.clear(Number(id), owner); again(id); return true; },
    // For the Gathering page: what this bot has while it gathers, in plain sentences.
    gatheringNotes(id) {
      const o = saved.whenGathering(Number(id)), on = [["noFall", "NoFall"], ["killAura", "Kill Aura"], ["autoArmor", "Auto Armor"], ["autoTotem", "Auto Totem"]].filter(([k]) => o[k]).map(([, t]) => t), cheats = on.slice(0, 2).filter(t => t === "NoFall" || t === "Kill Aura"), out = [];
      if (on.length) out.push(`While it gathers it has ${on.join(", ")}.${o.homeSafe && on.some(t => t !== "NoFall") ? ` Near home ${o.noFall ? "everything but NoFall" : "that"} rests.` : ""}`);
      if (cheats.length) out.push(`A server with an anticheat can kick or ban a bot for ${cheats.join(" or ")}. Switch ${cheats.length > 1 ? "them" : "it"} off on the Combat & safety page if yours has one.`);
      if (o.traceHide && !o.traceHideText) out.push("Tracking protection isn't working yet: enter your server's chat text for it on the Combat & safety page.");
      return out;
    },
    stats: id => ask(id, g => g.live(), null),
    forced: id => ({ by: overrides.owners(Number(id)), killAura: ask(id, g => !!g.options.killAura, !!{ ...saved.options(id), ...overrides.of(Number(id)) }.killAura) }),
    hiding: id => ask(id, g => g.hide.view(), null) || (saved.hiding.get(id) ? { ...saved.hiding.get(id), hiding: true } : null),
    nameOf: (bot, entity) => { try { return creatures.tag(bot, entity); } catch { return ""; } }
  };
  shared().combat = api;

  // ---- the page ----
  const gathering = id => !!saved.table("gathering_running")[id];
  const account = id => ctx.bots.list().find(b => b.id === id) || null;
  function overview() {
    const kits = saved.table("kits_config"), chest = kits.output === "chest" ? spotOf(kits.outputChest) : null;
    return {
      defaults: DEFAULTS, kitsChest: chest && { x: chest.x, y: chest.y, z: chest.z }, kitsSeen: saved.peek("combat_kits_seen"),
      bots: ctx.bots.list().map(b => {
        const g = of(b.id), config = saved.options(b.id), home = homes.of(b.id), p = g?.bot.entity?.position, by = overrides.owners(b.id), live = ask(b.id, x => x.live(), null);
        return { id: b.id, name: b.name, storageBot: !!b.storageBot, status: b.state?.status || "offline", gathering: gathering(b.id), gathers: gathers(b.id), otherwise: saved.otherwise(b.id), config,
          forced: by.length ? { ...overrides.of(b.id), by } : null,
          home: home && { ...home, dist: p ? Math.round(homes.away(home, p)) : null, near: !!p && config.homeSafe && g.nearHome() },
          live, flee: live && g.flee.view(), regear: live && g.gear.view(), hide: live && g.hide.view() };
      })
    };
  }
  const handle = fn => (req, res) => { try { res.json(fn(req) ?? overview()); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
  const known = req => { const id = Number(req.params.id); if (!account(id)) throw fail(404, "No such bot"); return id; };
  const inGame = id => { const g = of(id); if (!g?.bot.entity) throw fail(409, "That bot isn't in game"); return g; };

  ctx.http.get("/combat", handle(() => overview()));
  ctx.http.put("/combat/:id/config", handle(req => {
    const id = known(req), sent = req.body || {}, before = saved.options(id);
    if (sent.flight && !before.flight && gathering(id)) throw fail(409, "That bot is gathering. Flight would stop it from walking and mining; stop gathering first.");
    const now = saved.change(id, sent);
    homes.forget(id); again(id);
    const changed = [["noFall", "NoFall"], ["flight", "Flight"], ["autoTotem", "Auto Totem"], ["killAura", "Kill Aura"]].filter(([k]) => now[k] !== before[k]).map(([k, label]) => `${label} ${now[k] ? "on" : "off"}`);
    if (changed.length) { const text = `Combat: ${changed.join(", ")}`; ctx.bots.notify(id, text, "info"); ctx.log("info", `[${account(id).name}] ${text}`); }
  }));
  ctx.http.post("/combat/:id/gathering-options", handle(req => { const id = known(req); saved.useGathering(id); again(id); }));
  ctx.http.post("/combat/:id/home-here", handle(req => {
    const id = known(req), p = inGame(id).bot.entity.position;
    saved.change(id, { homeSpot: { x: p.x, y: p.y, z: p.z } });
    homes.forget(id); again(id);
  }));
  ctx.http.post("/combat/:id/gear-up", handle(req => {
    const id = known(req), g = inGame(id);
    if (g.isStorageBot()) throw fail(409, "A storage bot doesn't use kits");
    if (!homes.of(id)) throw fail(409, 'That bot has no home yet: stand it at home and press "Home is where the bot is now"');
    g.gear.gearUp(req.body || {});
  }));
  ctx.http.post("/combat/:id/fly", handle(req => {
    const id = known(req), g = inGame(id), b = req.body || {};
    if (!g.options.flight) throw fail(409, saved.options(id).flight ? "Flight is paused near home. Turn off Safe at home to fly here." : "Turn Flight on for this bot first.");
    if (b.action === "to") {
      const to = [b.x, b.y, b.z].map(v => v === null || v === "" || v === undefined ? NaN : Number(v));
      if (!to.every(Number.isFinite)) throw fail(400, "Fly to needs numbers for x, y and z");
      g.flight.to(...to);
    } else if (b.action === "up" || b.action === "down") {
      const n = Math.min(64, Math.max(1, Math.round(Number(b.blocks)) || 5));
      g.flight.up(b.action === "up" ? n : -n);
    } else if (b.action === "stop") g.flight.drop();
    else throw fail(400, "Unknown flight action");
  }));
  ctx.http.get("/combat/:id/armor", handle(req => {
    const id = known(req), g = inGame(id), slots = g.hands.slots(), reg = g.bot.registry;
    const plan = armorPlan(slots, reg, /nether/.test(String(g.bot.game?.dimension || ""))).map(s => ({ slot: s.slot, worn: s.worn?.name || null, wornScore: s.wornScore, best: s.best?.name || null, why: s.why, options: s.options.map(x => ({ name: x.item.name, slot: x.item.slot, score: Math.round(x.score * 10) / 10, usable: x.usable })) }));
    const weapons = g.hands.carried().filter(i => ["sword", "axe"].includes(items.kindOf(i.name))).map(i => {
      const { xp, ...rest } = items.enchOf(i, reg); let customName = null; try { customName = i.customName ? require("./src/text").clean(i.customName) : null; } catch {}
      return { slot: i.slot, name: i.name, customName, xpBoost: xp, enchants: Object.entries(rest).map(([k, l]) => `${k} ${l}`) };
    });
    return { autoArmor: saved.options(id).autoArmor, windowOpen: !!g.bot.currentWindow, lastError: g.armor.error, held: g.bot.heldItem?.name || null,
      items: g.hands.carried().map(i => `${i.count > 1 ? `${i.count}× ` : ""}${i.name} (slot ${i.slot})`), plan, weapons };
  }));

  closeAll = () => {
    for (const g of guards.values()) g.close();
    guards.clear(); stopWatching();
    if (shared().combat === api) delete shared().combat;
  };
}
module.exports = {
  name: "combat",
  description: "Combat & safety per bot: Kill Aura, Player escape, totems, armor, NoFall, Flight, hiding from traces, running away at home, and getting gear back after a death.",
  apiVersion: 1,
  init,
  shutdown: () => closeAll()
};
