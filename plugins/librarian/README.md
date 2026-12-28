# Librarian books (TorikBot plugin)

A job for any bot except the storage bot. Page: **Jobs → Librarian books**. Needs core rc.39 (exact trade counts); crafting 1.4.1 for book requests.

Each run:
1. Emeralds and books: from the chests named **Emeralds** and **Books** (names and optional x y z on the page), or from the storage network. Storage network (1.2.1, the owner: the bot gets its own): the bot walks to the storage chests that hold them (`storage.sources()`), takes them and calls `storage.reportContents()` before closing each chest, so the index is exact. Those chests are inside the walking area. Storage older than 1.18.0 falls back to `deliver()` to a Bring-To chest.
2. The list is by in-game NAME (custom SuperEnchants enchantments too: they are real registry enchantments, and the server's registry_data gives each one's name and max level; lore lines like "Blindness III" are read as a fallback). Order matters.
3. Chest output: each enchantment has a chest NAMED like it without the level ("Blindness III" goes into "Blindness"). The bot opens it to see how full it is; an enchantment is done at `fillPercent` (default 66) of the chest's slots. With `oneAtATime` (default) it buys the first unfinished enchantment, only as many as the chest needs (a plain click per trade once fewer are needed than the payment covers), stores them, then moves on. When no librarian has that book left right now, or none sells it, it goes on to the next one and starts from the top next run. A missing chest skips that enchantment with a problem. The fill seen at each open is shown on the page (`librarian_fill`).
4. Storage output: the storage bot's drop-off chest (the Drop inventory plugin's `dumpchest` name). Goal per enchantment = `storageKeep` books (default 32), counted from the storage index (Storage + Drop-Off chests, stored_enchantments in item_json, level >= the minimum). Same one-at-a-time order. Titles are checked on every open.
5. Books (and emeralds out of emerald blocks) running low: `TorikBotShared.crafting.request(item, n, { requester: "librarian" })` queues a crafting order (one open order per item; a failed one is retried after 30 minutes). Crafted items go through the dumpchest into storage; a chest source falls back to storage for the rest.
6. Leftover emeralds and books go back where they came from (storage: through the dumpchest).

**Look at librarians** lists each librarian's books and prices without buying.
Settings key `librarian_config`, jobs `librarian_bots`, results `librarian_last`. Enchantment ids are read from the server's registry_data at login and kept in `librarian_registry` (fallback: built-in alphabetical order). Names seen on librarians are kept in `librarian_seen` for the name suggestions.

## Walking area

Every walk stays inside a box around the spots the job uses (emerald and book chests, the hall spot, the chests it found by name) plus "Walking area margin" blocks (default 16, 0 = no limit). The villagers it finds are added to the box. A bot that starts outside the box does not walk back on its own: the run stops with "Not started: the bot is outside its walking area" and tries again every 5 minutes. Straight-line walks (when the pathfinder finds no path) stop before any drop deeper than one block, and before lava, fire, water or magma.

When the pathfinder finds no path (or stops short), the bot walks back along the route it really walked since it connected, then tries again. If it still fails, the message gives the bot position and says whether a path exists outside the walking area.

## Shared code (1.2.9)
Book reading (`src/books.js`), finding chests by name, the dumpchest name and taking items from storage chests moved to core rc.46 (`core/src/shared/trade/books.js` and `trade/chests.js`: `namedSpots`, `dumpChestName`, `takeFromNetwork`), shared with the Auto anvil plugin. Needs core rc.46.
