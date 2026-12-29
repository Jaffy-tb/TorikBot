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

1.3.4: `src/hand.js` (food into the hand with a number-key swap) written anew. It reports kept
and ignored clicks to the speed service.
