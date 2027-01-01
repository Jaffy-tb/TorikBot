# Auto eat (TorikBot plugin)

Utility → Auto eat. Every bot eats by itself; switch it off per bot on the page or on the
bot's Bot Control page. Settings key `autoeat_config` (rules for all bots) and
`autoeat_bots` (`{ id: { off: true } }`).

Rules (from the gathering and storage bots): plain food only, most filling first, risky food
last, golden apples only at low health and never fetched. Eats at `eatAt` hunger, or at
`eatHealthAt` health when the bar isn't full. Waits while a container is open, while it
uses an item and while it breaks a block.

Out of food and hungry (`tripWhenOut`):
- Gathering: its own home trip (dump + food through this plugin + heal), then back to work.
- Jobs that pause (fishing, mob farm): paused (controller lease when the controller plugin is
  on), food fetched, resumed.
- Crafting / smelting / trading / librarian mid-run: left alone; crafting and smelting call
  `shared.autoeat.safePoint(bot)` between steps, which tops up from chests close by.
- Storage bot: the storage plugin keeps eating between tasks, with these rules.

Food sources: `foodchest` (Food-role chests + listed chests) or `home` (/home, then chests
and barrels near the landing). Option `useStorage` (1.2.0, either source): after the Food
chests, storage chests the storage index says hold allowed food, up to `storageRange` (128)
away; the bot opens them itself and reports the contents back to the storage index. Old
`source: "storage"` configs become `foodchest` + `useStorage`. Nothing close by: /home first.

Shared API: `globalThis.TorikBotShared.autoeat` = { eatNow, pickFood, isFood, outOfFood,
isEating, foodCount, keepSlots, restock, safePoint, storageSettings, config, enabled }.

1.3.0: a job that can't pause may expose `busy(id)` (mid-run); Auto eat only waits for it
then (before, `dumpTrip(id)` answering meant busy, and Auto anvil answered whenever it was
switched on, so its bot never got food). Waiting rechecks every 30 s. At or below `starveAt`
(6) food while still waiting, it takes food close by at a quiet moment (no window, not
walking), without /home. `safePoint(bot, { travel })`.

1.4.0: a bot that gathers doesn't eat by itself near home (`restAtHome`, on). It still does at
`starveAt` food or `eatHealthAt` health, and gathering's own calls (healing, taking food along)
work as before, so a bot that comes home hungry takes food and eats it once it is out again.

1.5.0: raw meat, fish and potatoes are cooked instead of eaten (`cookRaw`, on). They don't count as
food to carry, are only fetched when nothing ready is left, and are eaten raw only at `starveAt`
food or `eatHealthAt` health; raw chicken (unless ticked) only at 2 food. `src/cook.js`: a bot with nothing else
cooks what it carries at up to 4 empty furnaces or smokers within 24 blocks, never at those the
Smelting plugin works with. `src/kitchen.js`: with less than `cookStock` (256) ready food in
storage, Smelting gets an order for the difference, never for potatoes. The storage bot leaves raw
food alone while there is anything ready to eat.
`shared.autoeat.cook(bot, { say, check, skip, range = 24, max = 64 })` -> `{ cooked, left, message }`;
`skip` = `[[x, y, z], ...]` or a function that gives such a list. It throws only what `check` throws, after
emptying its furnaces. `shared.autoeat.rawCount(bot)` = raw food it could cook, `isRaw(name)` = food that is cooked first.

1.5.2: a bot that can't get anything cooked eats raw food as before, at `eatAt`: a bot on its own
(`bot.torikAlone()`), and for 3 minutes any bot whose food trip brought nothing, whose trips are off or
that has been hungry with only raw food for 5 minutes. A job's own `eatNow` for a hurt bot takes it too.
Whoever cooks for a bot on its own sets `bot.torikCooking = true` meanwhile, so it waits for the meal;
`cook()` does that itself. `foodCount(bot)` counts raw food for a bot that eats it.

1.5.4: `shared.autoeat.ovens()` = the furnaces bots cook in right now, `[[x, y, z], ...]`, so another job leaves
them alone. `restock()` takes `skip` too, and `skip` is asked again before each furnace.

1.5.5: a job that takes a tool into the hand at the same moment no longer spoils the bite: it tries up to
three times. Jobs should ask `isEating(id)` before they change what is held (Gathering 2.0.24 does).

1.5.6: what a bot still has to plant for its base (`bot.torikPlants()`, a Set of item names) is neither eaten nor cooked, unless it starves.

1.5.7: a bot with nothing else to eat takes rotten flesh at 2 hunger or less, instead of starving. Any other food
comes first, and flesh with a name of its own is left alone.

1.5.8: a librarian bot nearly starved next to full chests.
- Chests known to hold food come first: Food chests, chests around home, storage chests, then a Food chest further
  away than `walkMax` (up to `storageRange`, on a trip up to 160 blocks). Chests around home nobody has looked into
  come last, those known to hold no food aren't opened, and a double chest counts once.
- One food trip at a time for each bot. `safePoint()` waits for a trip under way instead of starting another.
- At 2 food or 6 health a bot gets food first, whatever its job does: with Combat & safety 2.2.12 or newer
  (`holdFor`) the job waits meanwhile and goes on afterwards, also when it always has a window open. Without it the
  job's own `safePoint()` may then go /home for food. A trip that brought nothing is repeated after 45 s, not 3 minutes.

1.3.4: `src/hand.js` (food into the hand with a number-key swap) written anew. It reports kept
and ignored clicks to the speed service.
