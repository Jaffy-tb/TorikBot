# Fishing (TorikBot plugin)

Two modes, started per bot on the **Fishing** page (not on the storage bot):

- **Auto fish**: walks to the nearest open water (within 32 blocks) and fishes. Casts, waits for the bite, reels in, repeats. Reels in and recasts if nothing bites for 90 s. Pauses with a console alert when there is no rod, no water, or a full inventory.
- **Server AFK fish**: runs `/warp afk`, waits 5 s, finds open water within 32 blocks, walks to a dry block next to it with a clear view, equips the rod, looks at the water and right-clicks once. Each step (what it found, where it walks, why it failed) is written to the bot console. The server's AFK fishing does the rest. It casts again (one right-click) after a reconnect, a death, being moved more than 10 blocks from the spot, or when the rod isn't in hand. Optionally also when no bobber is seen near the spot (off by default, because a second right-click reels the line in).

Spots are shoreline blocks right at the water's edge. If the bot stops making progress for 5 s it hops back and tries again (3 tries), and if the pathfinder stops a block or two short it walks the last bit itself; it only casts once it's within a block of the spot. Walking uses its own rules (no digging, drops up to 3 blocks), and the bot's position is checked after walking, because the pathfinder reports success even when it found no path. The shore spot and the aim point are picked at random each time. After casting it waits for the bobber and only reports success once the bobber is in water; otherwise it reels in and tries again (3 casts), then reports why it failed.

**Junk list** (Fishing settings): item IDs such as `minecraft:rotten_flesh`, one per line. While fishing, the bot looks at the water and throws those items in: after each catch in auto mode, and on its regular checks in AFK mode. The rod is never thrown, and neither is anything with a name, enchantments or data of its own (such as a server's keys). "Add common fishing junk" fills in the usual junk catches.

The mode is saved, so fishing resumes after reconnects and restarts until you press Stop. All timings and the warp command are on the page.

Tests: `npm test` (Node 22+).
