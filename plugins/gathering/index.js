// Gathering: bots that mine and collect what you list and bring it home.
// This file only connects the plugin to core and to the other plugins; src/ does the work.
const { createStore, createChestList } = require("./src/settings");
const { createService } = require("./src/service");

let service = null;
module.exports = {
  name: "gathering",
  description: "Sends bots out to mine and collect what you list, keeps them alive, and brings the haul home.",
  apiVersion: 1,

  init(ctx) {
    const lib = ctx.lib || globalThis.TorikBotLib || {};
    const { Movements } = require("mineflayer-pathfinder");
    const store = createStore(ctx.db);
    try { const n = store.clearOldHomeAfter(); if (n) ctx.log("info", `"go home after so many items" switched off for ${n} bot${n > 1 ? "s" : ""}: they fill their bags now. It can be set again on the Gathering page`); }
    catch (e) { ctx.log("warn", `couldn't update the old "go home after" settings: ${e.message}`); }
    service = createService({ ctx, store, chestList: createChestList(ctx.db), lib, speed: ctx.speed || lib.speed, Movements });
    const mine = service;

    const answer = fn => async (req, res) => {
      try { res.json(await fn(req) || mine.view()); }
      catch (e) { if (!e.status) ctx.log("error", `Gathering page request failed: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); }
    };
    // Bot ids are numbers in core; accept the text form from the address.
    const idOf = req => ctx.bots.list().find(b => String(b.id) === String(req.params.id))?.id ?? req.params.id;
    ctx.http.get("/gathering", answer(() => null));
    ctx.http.put("/gathering/:id/config", answer(async req => { await mine.configure(idOf(req), req.body); }));
    ctx.http.post("/gathering/:id/start", answer(async req => { await mine.start(idOf(req)); }));
    ctx.http.post("/gathering/:id/stop", answer(async req => { await mine.stop(idOf(req)); }));
    ctx.http.post("/gathering/:id/home", answer(req => { mine.home(idOf(req)); }));
    // Boxes to dig out: any number of bots on one.
    ctx.http.post("/gathering/boxes", answer(async req => { await mine.saveBox(req.body); }));
    ctx.http.post("/gathering/boxes/:box/start", answer(async req => { await mine.startBox(req.params.box); }));
    ctx.http.post("/gathering/boxes/:box/stop", answer(async req => { await mine.stopBox(req.params.box); }));
    ctx.http.post("/gathering/boxes/:box/remove", answer(async req => { await mine.removeBox(req.params.box); }));
    ctx.http.get("/gathering/:id/position", answer(req => mine.position(idOf(req))));

    ctx.ui?.addPage?.("/gathering");
    ctx.bots.addRole?.(b => mine.has(b.id) ? "gathering" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => mine.has(to) ? "This bot is busy gathering, so it can't take over the storage. Switch its gathering off before you try again." : null);
    ctx.bots.onConnect((bot, b) => mine.connected(bot, b));
    ctx.schedule.every(10000, () => mine.supervise());

    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.gathering = {
      goHome: id => mine.goHome(id),
      dumpTrip: (id, reason) => mine.dumpTrip(id, reason),
      collect: (id, request) => mine.collect(id, request),
      cancelCollect: id => mine.cancelCollect(id),
      canGather: (item, registry) => mine.canGather(item, registry),
      netherTrips: id => mine.netherTrips(id),   // whether this bot goes to the Nether for what is only found there
      onRequest: id => mine.onRequest(id),
      canJoin: id => mine.canJoin(id)
    };
    shared.jobs = shared.jobs || {};
    shared.jobs.gathering = {
      label: "Gathering", kind: "ongoing", ownThread: true,   // core threads/: a bot with only this job can run in a thread
      has: id => mine.has(id), pause: id => mine.pause(id), resume: id => mine.resume(id), foodTrip: (id, reason) => mine.foodTrip(id, reason),
      progress: id => mine.progress(id)   // how far it is, for the Progress page and its warnings
    };
  },

  async shutdown() { await service?.shutdown(); service = null; }
};
