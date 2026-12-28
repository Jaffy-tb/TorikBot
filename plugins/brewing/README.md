# Auto brewing (TorikBot plugin)

Order a potion (Strength, Swiftness, Fire Resistance ...), its strength (normal, long with redstone, II with glowstone), the bottle (drinkable, splash with gunpowder, lingering with dragon's breath) and how many. The bot brews them in your brewing stands and puts them away.

Needs core rc.48 (core's openChest opens brewing stands). Uses the storage plugin (ingredients), the crafting plugin and the smelting plugin (missing ingredients), and the controller when it is on.

## What a round does
1. **Plan** (`src/recipes.js`): vanilla 1.21 / 26.x mixes. Water -> nether wart (Awkward) -> the potion's ingredient -> fermented spider eye (Invisibility, Slowness, Harming, Weakness) -> redstone / glowstone -> gunpowder -> dragon's breath. When there is a choice (Harming from Healing or Poison), the chain with more ingredients in stock wins.
2. **Ingredients**: one of each ingredient per stand, one glass bottle per potion, a blaze powder per stand for fuel. Taken out of the storage network by the bot itself (core `takeFromNetwork`: it opens the storage chests and reports their contents, so storage counts are right at once). Only plain items count (core rc.41 rule); potions only with plain `potion_contents` (no custom effects, name or colour).
3. **Missing ingredients**: crafting (`shared.crafting.request`, glass bottles, blaze powder, fermented spider eyes, glistering melons, golden carrots, magma cream, sugar ...), else smelting (`shared.smelting.order`) for smeltable things, else the controller (`supply`, gathering). Glass for bottles: with the controller on, crafting asks smelting itself; without it, brewing orders glass from smelting. It brews what it can with what it has; with nothing to brew the order waits and looks again every `shortCheckMinutes` (other orders run meanwhile).
4. **Water**: holding a glass bottle it uses it on the water source block (or a water cauldron), one bottle at a time, checking each one filled. The water spot must be a still source block.
5. **Brewing** (`src/stand.js`): window slots 0-2 bottles, 3 ingredient, 4 fuel. Bottles go in with shift-clicks; the ingredient and fuel go in ONE item at a time with core's checked `clicks.fill` (vanilla shift-clicks blaze powder into the fuel slot and whole stacks into the ingredient slot, so shift-click isn't used there). It checks the stand starts (brew time property) and, after each brew, that every bottle changed into the expected potion before adding the next ingredient. Each stand runs on its own clock; the bot visits whichever is ready next.
6. **Output**: finished potions into the chest the owner picked or into the dumpchest (storage). Leftover ingredients and bottles go into the dumpchest when there are no more orders.

## Potion ids
`potion_contents` carries a numeric potion id. The table in `recipes.js` is the vanilla registry order; the bot also learns the real ids from what it fills and brews (`brewing_potion_ids`) in case a version translator numbers them differently. A brew is accepted when the bottles changed; the name check only teaches ids.

## Job rules
- `TorikBotShared.jobs.brewing` (on-demand). Not the storage bot. Controller lease while an order runs (no home dump); Send home / Dump all leave it alone; dumps keep brewing items and potions. Combat's Kill Aura is off while it works.
- Settings `brewing_config`, `brewing_running`, `brewing_orders`, `brewing_potion_ids`, `brewing_last`.
- Page: Jobs -> Auto brewing (bot, stands "Add the stand the bot looks at", water "Water is next to the bot", orders with the steps and what storage has, output). Role page "brewing".

Tests: `node --test test/*.test.js` (fake 26.1 brewing stands that brew by vanilla rules: ignored clicks, two stands, storage pulls, a crafting request, no fuel, water cauldron).

## 1.1.0
- **Finds brewing stands** (the owner, 2026-12-14): "Find stands nearby" on the page adds every brewing stand within `findRadius` (16) of the bot and the water. With `findStands` on (default) the bot also looks by itself at the start of each round and adds what it finds (up to 16); a listed stand that's gone (broken) comes off the list. Stands no longer need to be set by hand.
- **Keep a chest stocked** (the owner: "keep chest full", re-check every 10 minutes): keep rules (`brewing_rules`) = potion + strength + bottle + chest + "keep N" or "keep it full" + `everyMinutes` (10). When due, the bot opens the chest, counts that potion (plain only) and empty slots (potions don't stack: full = every empty slot), and orders the difference as a normal order (`rule`, `chest`) that delivers straight into that chest. No new order while one for the rule is still open; a failed one is queued again on the next check. "Check now", Pause/Resume and Remove on the page.

## 1.1.2
The owner: the first two steps of Splash Healing brewed, then the potions stayed in the stand. The server sends a brewing stand's fuel bar and brew time AFTER the window's items. Before the gunpowder step the fuel slot was empty (its blaze powder already burned into the fuel bar), the bar hadn't arrived yet, and the bot carried no spare powder, so it called the stand "out of fuel" and gave up on it. Now it waits for the fuel bar and the brew time (2 s) before judging, tries without fuel when the bar never comes (the start check catches a real no-fuel), and only calls a stand stuck after 4 looks with no brew time. Test: lagging fake server (brews 2x slower, properties 600 ms late).

## 1.1.3
The owner: "it made something else than Potion of Infestation" on all three stands, so the gunpowder never went in. The check after each brew wanted bottles with nothing but `potion_contents`; the server (or a version translator) evidently adds more to brewed potions. Plain now only rejects real custom-item markers (custom/item name, lore, custom_data, custom_model_data, item_model, enchantments, equippable, custom effects or name in the contents) and lets other components through. A refused brew now lists what each bottle really was (item, potion id, component types) so the next report says exactly why.

## 1.1.4
the owner's report from 1.1.3's new message: `potion #1 (named) [potion_contents, custom_name]` x3 after the stone step. The server (or a version translator) hands Infestation back as a stand-in potion id (#1) with a custom name. When every bottle changed, all are alike and the only extra is that name, the bot now learns the signature (bottle + id + name) as the expected potion (`brewing_potion_ids` key `sig:<item>:<potion>`) and carries on; P.read recognises learned signatures, so delivery and keep-rule counting see them too. Named stand-ins never teach numeric ids (#1 stays Mundane).

## 1.2.0
The owner: take potions from storage that aren't the level we want and upgrade them (drinkable Fire Resistance -> splash). `reusePotions` (default on): each round looks at carried potions and the storage index (chest_contents of Storage chests) for potions on the order's way: contents on the planned chain, bottle no further along (potion < splash < lingering; vanilla potion mixes work in any bottle). `R.stepsFrom(order, state)` gives the remaining steps; each stand gets one load of one kind with its own steps, part-made first (closest to done), then fresh water bottles. It takes exactly those potions (pick with a quota) and only the ingredients those steps need. Finished target potions in storage are taken first, but only when the order delivers into a chest (into storage they would just go back). Server-named potions count once their signature is learned.

## 1.3.0
The owner: pick up where it left off when the bot leaves the game, instead of stopping. When the bot leaves (or Combat escapes, or Stop is pressed) mid-order, the order goes back to "queued" with `resumed` instead of "failed". When it runs again (the bot logs back in, a restart finds an order still "running", or "Try again"), `sweepStands` first lets brews still going finish, then takes every bottle and ingredient out of the stands; the next round finishes those carried part-made potions with only the steps they still need (1.2.0 reuse), so no water bottles or ingredients are wasted.

## 1.3.1
1.1.4 still refused `potion #1 (named)`: the stand-in (Mundane id + the real name) carries the real potion's effects as custom effects, which the named check refused. Named stand-ins may now have custom effects/colour; the learned signature is bottle + the whole potion_contents + the name. (Checked against a real prismarine-item 26.1 item.)

## 1.3.2
The owner (2026-12-16): keep rule "not looked yet", bot just standing there, no 10-minute checks. Cause: the job's loop ended when the bot wasn't "online" (auto-login holds "online" until /login is done, and the runner starts 3 s after connecting), and the runner object stayed, so nothing ever restarted it. Now the loop waits while the bot isn't in the game and only ends on Stop; runner.alive() tells a dead loop apart, login/Check now/rule add restart it, and a 30 s watchdog restarts it while Auto brewing is on. Built and tested on core rc.67.
