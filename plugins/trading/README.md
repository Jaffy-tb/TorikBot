# Emerald trading (TorikBot plugin)

A job for any bot except the storage bot. Page: **Jobs → Emerald trading**.

Each run:
1. Takes the trade item (e.g. wheat) out of the supply chests with shift-clicks, keeping a few slots free for emeralds.
2. Visits every villager of the chosen type near the hall spot (or the first supply chest), nearest first. For each: right-clicks it, reads its offers, picks the "item → emerald" offer, and shift-clicks the result until the villager is sold out or the bot runs out of the item. Every trade is counted from the server's real inventory, never assumed.
3. Out of the item with villagers still in stock: puts the emeralds away if room is tight, refills, carries on (up to the refill limit).
4. Emeralds go into the chest named **Emeralds** (or your name), or into the storage network's drop-off chest (the Drop inventory plugin's `dumpchest` name). A chest's title is checked every time it opens; nothing goes into a chest with another name.
5. Leftover trade items go back to the supply chests (setting).

The timer starts a run every N minutes while the job is on (first run right away). **Run now** works with or without the job.

Settings key `trading_config`, job bots `trading_bots`, last results `trading_last`, found chests `trading_found`. No core changes.
Tests: `NODE_PATH=<scratch install with vec3> node --test test/*.test.js`.

## Walking area

Every walk stays inside a box around the spots the job uses (supply chests, emerald chest, the hall spot, the chests it found by name) plus "Walking area margin" blocks (default 16, 0 = no limit). The villagers it finds are added to the box. A bot that starts outside the box does not walk back on its own: the run stops with "Not started: the bot is outside its walking area" and tries again every 5 minutes. Straight-line walks (when the pathfinder finds no path) stop before any drop deeper than one block, and before lava, fire, water or magma.

When the pathfinder finds no path (or stops short), the bot walks back along the route it really walked since it connected, then tries again. If it still fails, the message gives the bot position and says whether a path exists outside the walking area.

## Filling up (1.2.2)

Before going to the villagers the bot fills at least "Fill the inventory to at least (%)" (default 95) of the room it may fill (all empty slots minus the ones kept free for emeralds) with the trade item. If the supply chests it may check do not get it there, it also checks the chests emptied in the last few minutes (longest ago first), in case the hoppers refilled them. The console line after filling shows how many slots the trade item and other things take.

## Finding more supply chests (1.2.3)

When the listed supply chests do not fill the bot, it opens other chests within "Look for more supply chests within" blocks (default 8) of the listed ones. A chest holding the trade item is used and added to the supply list; one holding other things is skipped for a day, an empty one for the cooldown. The emerald chest, the dumpchest and the storage network chests are never opened for this. The supply list now holds up to 256 chests, and "Look around this bot" lists chests within 16 blocks.

## Several trades (1.3.0)

The page has a tab per trade (for example pumpkins with farmers and sticks with fletchers). Each trade has its own name, villager type, item, supply chests, villager hall spot, search radius and villager count; every other setting is shared. A bot with the job does every trade, one after the other ("Does: All trades"), unless a helper bot is set to a trade: while that helper is online it does that trade and the All bot skips it. Settings live with the trade, so a helper uses the same chests and hall. A bot doing several trades walks inside one box around all of their spots. Settings: trading_config.trades [{id, name, profession, inputItem, supplyChests, hallSpot, searchRadius, maxVillagers}] (the first trade stays at the top level, id "main"); trading_bots[id].trades = null (all) or [ids].

## Storage, crafting, finishing the round (1.4.0, needs core rc.68 for crafting it itself)

Per trade: "Supply chests empty: take it from the storage network" (default on): the bot takes the item from the storage chests itself and reports their contents, so storage counts stay right. "When there is none in storage either": Do nothing, Ask the crafting bot for a shulker box worth (27 stacks; with nothing at all to trade it waits up to "Wait for a crafting order" minutes, then takes them from storage), or Craft it itself (sticks only: planks from storage, else logs -> planks, crafted in the bot own 2x2 grid). Default for sticks: ask the crafting bot.
When it runs out with villagers left, it refills and goes back to the villager it stopped at; if the run has to end, it remembers that villager and the ones after it (settings key trading_resume), the next run comes 10 minutes later and starts there.

1.4.1: a trade needs no supply chests: with none listed it takes the item straight from the storage network (and asks crafting / crafts when storage has none). The walking area includes the storage chests that hold the item and the drop-off chest.

1.4.2: after a refill it walks back to the villager hall before looking for villagers again (from storage it saw none and ended the run early). Taking from storage goes chest by chest until the bot is full or storage is out, before crafting.


1.4.3: a villager that doesn't buy the trade item is remembered by its spot for a day (settings key trading_notbuyer) and skipped, and those don't count toward "villagers per run" (RealisticVillagers hide their job: the stick bot spent a whole run on 40 farmers in the pumpkin hall).


1.4.4: the slots kept free for emeralds are made free before and after filling up, and when a villager says the inventory is full: spare stacks of the trade item go into the drop-off chest (the stick bot ended up with every slot full of sticks and got "inventory full" from all 47 fletchers).


1.4.5: after putting emeralds away mid-round (a trip to the drop-off chest at storage) it walks back to the villager hall; before, every villager was out of sight ("the villager is gone" for all of them). Room for emeralds is made right after a refill, while the bot is still at storage.


1.4.6: after sending /home for a bot outside its walking area it waits up to 10 seconds for the new position before refusing the run (a run was refused with the bot already home, "thousands of blocks from the nearest set spot").


1.4.7: crafting sticks makes only as many as the free slots hold; leftover planks are crafted in the next round (it warned "taking Stick out of the table did nothing (is the inventory full?)" on every refill).


1.4.8: storage stock is counted as loose items only. Items packed in compacted shulker boxes can only be unpacked by the storage bot, so the trader used to see "8640 sticks there", take 0 and stop the run; now it goes on to craft sticks from logs or planks, and says when it can't take any.


1.4.9: right after joining, a run waits up to 10 seconds for the bot's real position before deciding it is outside its walking area, and after /home it checks again whatever the teleport reported (the first run after a restart was refused with the bot already home).


1.4.10: crafting planks uses only as many logs as the free slots hold as planks (storage handed over 711 acacia logs for 192 asked and the craft overfilled the inventory), and logs it already carries are used before taking more.


1.4.11: making room also puts spare logs and planks into the drop-off chest (keeping 4 stacks to craft from), and a run that starts with no trade item makes room to fill up or craft in. The stick bot was left full of acacia planks and logs and every run stopped with "No stick in the storage network".

1.4.12: sticks (or logs to craft them from) packed in compacted shulker boxes: the trader asks the storage bot to unpack them (storage api.unpack) and waits up to 10 minutes, instead of stopping the run "out of stick" with 36288 packed.

1.4.22: other plugins can see what is sold to villagers (`TorikBotShared.trading.items()`), and orders to the crafting bot say that they are for trading, so nothing is bought for it. What was bought or made for something else (a build, books) stays in storage for a day.

1.4.23: a trader whose bag is too full puts what it neither trades nor needs into the dumpchest itself (`src/leftovers.js`). It keeps its gear, one bow, food, what its jobs want kept, and everything with a name, lore, enchantment or data of its own. When there is still no room, the message says that the bag is full and with what, instead of "No stick in the storage network".
