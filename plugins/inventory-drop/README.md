# Drop inventory (TorikBot plugin)

Empties a bot's inventory:
1. into chests, trapped chests or barrels within 10 blocks (setting), nearest first;
2. whatever is left (no chest, or they're full) is dropped at the feet of a trusted player the bot can see. The trusted list comes from the **Trusted players** plugin.

**Triggers**
- **Drop inventory** page: a button per bot, with a choice of "Chest, else trusted player", "Chest only" or "Trusted player only".
- **Whisper**: a trusted player sends the bot a private message with the command (default `!drop`, e.g. `/msg MyBot !drop`). The bot walks to that player and drops everything there. Untrusted players are ignored and show as an alert.

The storage bot drops through its task queue so it never collides with storage work, and it skips chests registered with the storage plugin (setting). Food is kept by default so auto-eat keeps working.

**Never drop these items** (Drop inventory page): a keep list of item ids, like `diamond_sword` or `totem_of_undying`, with `*` as a wildcard (`*_pickaxe`, `*shulker_box`). Kept items stay in the inventory for every drop, button or whisper. Add them by typing an id or by clicking an item the bots are carrying right now. Saved in settings key `inventory_drop_config.keepItems`. Results show in the bot's Bot Control console and the Activity Log.

**Dump chest (1.4.0)**: "Dump ONLY into the chest named" (default on, name `dumpchest`). Home trips put items only into a chest whose name matches; the bot reads the chest's title each time it opens it and never puts anything in a chest with another name. Where it is: chests the storage plugin scanned with that name, else the bot opens the chests within 16 blocks of home to find it and remembers the spot (settings key `inventory_drop_named_chests`). Off: the storage network's Drop-Off chests, as before. The gathering plugin (1.5.9+) uses the same chest for its own home trips while this is on.

**Auto dump**: fishing and gathering bots go home and dump when the inventory is full, then go back to their job (gathering: even if its "when full" is set to keep going).

**Dump all bots**: every bot in the world, one at a time: it pauses its job, goes home, dumps (keeping its job's tools: fishing rod and junk for fishing; tools, armour, food and some blocks for gathering; an elytra and rockets for a bot that may glide on long trips), then goes back to its job. Bots with no job stay home. The storage bot is left out, because its job is sorting the dump chest. "Stop after this bot" ends it early. Needs fishing 1.5.0+ and gathering 1.5.9+ to wait for each bot's trip; older ones fall back to a plain home trip.

**Jobs**: each bot shows its job: Storage (the storage bot), Fishing, Gathering, or none.

Tests: `npm test` (Node 22+).

## Take off what one bot wears

`POST /api/inventory-drop/<bot id>/take-off` with `{ "slots": [5, 6, 7, 8] }` (helmet, chestplate, leggings, boots) takes those pieces off
and puts them in the dump chest, one at a time. The bot must be home. It only happens when asked this way; nothing in TorikBot calls it.
Switch Auto Armor, Regear and Armor from storage off for that bot first (Combat & safety), or it dresses itself again.
