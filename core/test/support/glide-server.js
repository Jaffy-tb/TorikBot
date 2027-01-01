"use strict";
// The made-up server of the flight tests with an elytra in the bag: number-key swaps, wings that open in the air,
// rockets that pull whoever glides. rules.wings: false refuses to open them; rules.lag: ms until a rocket shows.
const { createFlightServer } = require("./flight-server");
const { randomUUID } = require("node:crypto");
const CHEST = 6, BAR = 36;

async function createGlideServer({ items = [["elytra", 9, 1], ["firework_rocket", 10, 16]], ...o } = {}) {
  const server = await createFlightServer({ size: 14, ...o }), { registry, rules } = server, Item = require("prismarine-item")(registry);
  const slots = Array(46).fill(null), fill = items => { for (const [name, slot, count, used] of items) { slots[slot] = new Item(registry.itemsByName[name].id, count); if (used) worn(slots[slot], used); } }; fill(items);
  // The library sends no wear by itself for these versions.
  function worn(i, n) { i.components = [{ type: "damage", data: n }]; i.componentMap = new Map(i.components.map(c => [c.type, c])); }
  const glide = server.glide = { slots, opened: 0, used: 0, landings: [], clicks: 0 }; let ids = 5000;
  server.onJoin = p => {
    const { c } = p, send = () => { if (!p.gone) c.write("window_items", { windowId: 0, stateId: 1, items: slots.map(i => Item.toNotch(i)), carriedItem: Item.toNotch(null) }); };
    const wings = on => { p.gliding = on; if (!p.gone) c.write("entity_metadata", { entityId: 1, metadata: [{ key: 0, type: "byte", value: on ? -128 : 0 }] }); };
    const wear = setInterval(() => { if (p.gone) return clearInterval(wear); if (p.gliding && slots[CHEST]) { worn(slots[CHEST], (slots[CHEST].durabilityUsed || 0) + 1); send(); } }, 1000);   // a second in the air costs one
    let held = 0; send(); server.give = items => { fill(items); send(); }; if (server.rejoins) wings(true);
    c.on("held_item_slot", q => { held = q.slotId; });
    c.on("window_click", q => { glide.clicks++; if (q.mode === 2) { const h = BAR + q.mouseButton, t = slots[h]; slots[h] = slots[q.slot]; slots[q.slot] = t; } send(); });
    c.on("entity_action", q => { if (q.actionId !== "start_fall_flying" && q.actionId !== 8) return; const ok = rules.wings !== false && !p.ground && !p.gliding && slots[CHEST]?.name === "elytra"; if (ok) glide.opened++; wings(ok); });
    c.on("use_item", () => {
      const i = slots[BAR + held]; if (i?.name !== "firework_rocket" || !p.gliding) return;
      if (!--i.count) slots[BAR + held] = null; glide.used++; const id = ids++;
      setTimeout(() => {
        if (p.gone) return; send();
        c.write("spawn_entity", { entityId: id, objectUUID: randomUUID(), type: registry.entitiesByName.firework_rocket.id, x: p.pos.x, y: p.pos.y, z: p.pos.z, pitch: 0, yaw: 0, headPitch: 0, objectData: 0, velocity: { x: 0, y: 0, z: 0 } });
        c.write("entity_metadata", { entityId: id, metadata: [{ key: 9, type: "optional_unsigned_int", value: 2 }] });
        setTimeout(() => { if (!p.gone) c.write("entity_destroy", { entityIds: [id] }); }, 1300);
      }, rules.lag || 50);
    });
    p.landed = dy => { glide.landings.push(dy); wings(false); };
  };
  return server;
}
module.exports = { createGlideServer };
