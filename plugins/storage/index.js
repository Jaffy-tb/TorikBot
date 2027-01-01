// TorikBot storage plugin: chests, item index, sorting, delivery and auto-eat.
// Core loads this folder and calls init(ctx). Everything the plugin uses from
// core arrives in ctx and is handed out by src/host/*. Nothing here requires a
// core file directly.
const bridge = require("./src/host/bridge");

module.exports = {
  name: "storage",
  description: "Chest registry, item index, drop-off sorting, deliveries and automatic eating.",
  apiVersion: 1,
  init(ctx) {
    // Bind first: every plugin module reads core services from host/ when loaded.
    bridge.bind(ctx);
    const db = ctx.db;
    require("./src/database/schema").migrate(db);
    // Protocol fixes must be in place before any bot connects.
    if (!ctx.own) try { require("./src/bot/protocol-patches").apply(); } catch (e) { ctx.log?.("warn", "Protocol fix failed", { error: e.message }); }
    // 1.14.0: "similar names" no longer splits food and other non-building groups. Update
    // chest labels once so the next Sort merges e.g. cooked salmon and cooked cod again.
    try {
      if (db.prepare("SELECT value FROM settings WHERE key='storage_labels_rev'").get()?.value !== "2") {
        if (require("./src/storage/categories").options().similarNames) { const r = require("./src/storage/placement").relabelAll(); ctx.log?.("info", `Chest labels updated for the new similar-names rule: ${r.relabeled} relabeled, ${r.freed} freed`); }
        db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('storage_labels_rev','2')").run();
      }
    } catch (e) { ctx.log?.("warn", "Label update failed", { error: e.message }); }

    const settings = require("./src/config/settings");
    const tasks = require("./src/plugin/tasks");
    const routes = require("./src/plugin/routes");
    // Registering the task types puts tasks interrupted by the restart back in the queue (core rc.60).
    tasks.registerTasks();
    // A transfer cut off by the restart is cleaned up first, then the interrupted task carries on.
    try { tasks.afterRestart(); } catch (e) { ctx.log?.("warn", "Restart cleanup check failed", { error: e.message }); }
    routes.mount(ctx.http);
    ctx.status.add(routes.status);
    for (const [name, run] of Object.entries(routes.commands)) ctx.commands.register(name, run);
    ctx.ui.addPage("/storage");
    ctx.ui.addPage("/chests");
    // Items the storage bot is carrying belong to its transfer journal: don't hand storage to another bot mid-transfer.
    // 1.24.0: every storage bot keeps its own journal, filed under the storage bot's id; changing the
    // storage bot would hand one bot's journal to another, so wait until none is open.
    const holds = require("./src/storage/holds");
    const journalOpen = () => holds.any() || holds.any("storage_shulker_pending");
    ctx.bots?.addStorageBotVeto(() => journalOpen() ? "A storage bot has an unresolved transfer or a shulker box left out. Recover or clear it on the Task Queue page first." : null);
    const isStorageBot = id => (ctx.bots?.isStorageBot ? ctx.bots.isStorageBot(id) : id === ctx.bots?.storageBotId?.());
    // Storage helpers (core rc.65, Bots page): a helper uses the storage bot's settings (Drop-Off,
    // Storage and Trash chests, shulker work spot, rules), so there is nothing to set up for it.
    // It can't hold another job, and it can't stop helping while it carries items mid-transfer.
    const shared = bridge.shared();
    shared.jobs = shared.jobs || {};
    shared.jobs.storage = { label: "Storage", kind: "ongoing", has: id => isStorageBot(id) || !!ctx.storages?.isStorageBot(id) };
    ctx.bots?.addStorageHelperVeto?.((id, on) => {
      if (on) {
        for (const [name, j] of Object.entries(shared.jobs || {})) {
          if (name === "storage") continue;
          let has = false; try { has = !!j?.has?.(id); } catch {}
          if (has) return `That bot has the ${j.label || name} job. Stop it first; a storage helper only does storage work.`;
        }
        return null;
      }
      const open = (ctx.bot.runAs ? ctx.bot.runAs(id, () => !!holds.get() || !!holds.get("storage_shulker_pending")) : false);
      return open ? "That bot carries items mid-transfer or has a shulker box left out. Let it finish (or recover it on its Task Queue page) first." : null;
    });
    // 1.26.12: every bot's live connection, to tell which bot picked up a packed box the storage
    // bot broke but couldn't pick back up.
    require("./src/storage/roster").install(ctx.bots);
    // Human-like head movement for storage bots (looks along its path, glances at chests).
    ctx.bots?.onConnect?.((bot, { id }) => { if (isStorageBot(id)) { require("./src/bot/human-look").install(bot); require("./src/storage/dropoff-watch").watch(bot); } });
    try { require("./src/bot/human-look").install(ctx.bot.getBot()); require("./src/storage/dropoff-watch").watch(ctx.bot.getBot()); } catch {}
    // 1.22.0: index what shulker boxes already in storage hold (once the item registry is known).
    let boxesIndexed = false;
    const indexBoxes = bot => { if (boxesIndexed || !bot?.registry) return; boxesIndexed = true; try { const n = require("./src/storage/inventory-index").rebuildShulkerIndex(bot.registry); if (n) ctx.log?.("info", `Indexed the contents of ${n} packed shulker box(es) already in storage`); } catch (e) { ctx.log?.("warn", "Shulker box index failed", { error: e.message }); } };
    ctx.bots?.onConnect?.((bot, { id }) => { if (id === ctx.bots.storageBotId?.()) indexBoxes(bot); });
    try { indexBoxes(ctx.bot.getBot()); } catch {}
    // Pictures, and the storages of bases that stay apart, are the main storage's work.
    if (!ctx.own) {
    // Custom item icons (ProjectE red matter...): keep a copy of the resource pack the server sends.
    ctx.bots?.onConnect?.((bot, { id }) => require("./src/storage/pack-capture").watch(bot, {
      id, hidden: !!ctx.bots.list?.().find(b => b.id === id)?.vpn,
      log: (level, msg) => ctx.log?.(level, msg),
      onSaved: () => { try { require("./src/storage/item-icons").packIcons().reload(); } catch {} }
    }));
    // Minecraft's own item pictures: downloaded from Mojang once, never bundled.
    let bundled = false; try { require.resolve("minecraft-assets"); bundled = true; } catch {}
    if (!bundled && process.env.NODE_ENV !== "test") setTimeout(() => require("./src/storage/mojang-assets").ensure({ log: (level, msg) => ctx.log?.(level, msg), onReady: () => require("./src/storage/item-icons").reload() }), 3000).unref();
    if (ctx.storages) require("./src/plugin/own-storages").install(ctx);
    }
    // Storage API for other plugins (smelting, crafting): globalThis.TorikBotShared.storage.
    require("./src/plugin/shared").install();
    if (!ctx.own) require("./src/plugin/from-afar").hear(ctx);
    ctx.schedule.tick(tasks.tick);
    ctx.schedule.every(settings.dropScanSeconds * 1000, tasks.dropoffMonitor);
  },
  // In a thread with the bots of such bases (core threads/) there is no main storage: only their own are looked after.
  tend(ctx) {
    bridge.bind(ctx);
    try { require("./src/bot/protocol-patches").apply(); } catch (e) { ctx.log?.("warn", "Protocol fix failed", { error: e.message }); }
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {}; shared.jobs = shared.jobs || {};
    shared.jobs.storage = { label: "Storage", kind: "ongoing", has: id => !!ctx.storages?.isStorageBot(id) };
    require("./src/plugin/own-storages").install(ctx);
  },
  // In a thread with bots of the main base (core threads/): the storage stays with the main program, its bots
  // look things up in the same index and report what they take and bring.
  remote(ctx) { bridge.bind(ctx); require("./src/plugin/from-afar").install(ctx); },
  shutdown() {}
};
