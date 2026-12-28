# Auto anvil (TorikBot plugin)

On a test server (custom enchants) two books of the same enchantment and level combine in an anvil into the next level, past the vanilla maximum: 2x Fortune III -> Fortune IV, 2x Fortune IV -> Fortune V, and so on. Add an order (enchantment + level + how many) and the bot builds the book.

Needs core rc.46 (anvils open through core's openChest, shared book reading and storage pulls) and XP farm 1.0.7 (`farmTo`). Uses the librarian's chests and registry, the storage plugin (books and anvils from storage), the crafting plugin (new anvils), and the controller when it is on.

## What a run does
1. **Books**: books with only that enchantment, from what the bot carries, the chest named after the enchantment (the librarian's chests, e.g. "Fortune"; if no spot is known it walks to the librarian's hall spot and looks around) and the storage network (the bot opens the storage chests itself and reports their contents, like the librarian and crafting). `plan.planBooks` picks the fewest combines top-down: a book of the target level, else two of the level below, and so on (higher books first, carried before chest before storage, low work penalty first).
2. **Not enough books**: `whenShort` wait (default; it checks again every `shortCheckMinutes`, and the librarian job keeps buying when the enchantment is on its list) or stop. The message says how many books of which level are missing.
3. **Batches**: books don't stack. It takes what fits (lowest levels first), combines, then takes more. A high target needs one book of each level at once, so it dips into the kept-free slots (down to one) rather than stop.
4. **Combining** (`src/anvil.js`): shift-click book A (lands in input 0), book B (input 1), read the result slot and the price (window property 0, `craft_progress_bar`), shift-click the result. Every click is checked against the server (core clicks sync) and retried when ignored; speed service click-ok / click-ignored. No rename packet is sent. Refuses a result that isn't the next level, says "Too Expensive!" when the anvil shows no result at 40+ levels, and puts both books back when it lacks levels.
5. **XP**: lowest level pairs first. Before a combine it farms with the XP farm plugin (this bot's XP farm settings) up to exactly that combine's price, then spends it right away: levels low down cost far fewer XP points than high ones, so it never farms more than the next combine needs. Prices the anvil shows are learned (`anvil_costs`, by enchantment, level and both work penalties) and replace vanilla's guess. `maxCost` caps one combine (0 = no limit).
6. **Anvils**: when the anvil is gone (it broke), it places a new one on the same spot (on the block under it) from the spares it carries (`spareAnvils`). Spares come from storage (anvil, then chipped/damaged); none in storage -> `shared.crafting.request("anvil", craftAnvils, { requester: "anvil" })`, and with no anvil at all it waits for that order (`craftWaitMinutes`), farming XP meanwhile up to `waitFarmLevel` (default 30, 0 = just wait; silverfish-only Kill Aura as always).
7. **Output**: the finished book goes into the output chest the owner picked, or into the dumpchest for the storage bot. Books it took but didn't use go back to the enchantment's chest (else the dumpchest).

## Job rules
- `TorikBotShared.jobs.anvil` (on-demand). Not the storage bot. The bot may also have the XP farm job: while an order runs the anvil pauses it (and takes a controller lease with no home dump when the controller is on); between orders and while waiting for books both are given back. Send home / Dump all leave it alone mid-job; dumps keep enchanted books and anvils.
- Settings `anvil_config`, `anvil_running`, orders `anvil_orders`, prices `anvil_costs`, remembered chests `anvil_found`, last chest look `anvil_chest_seen`, crafting request `anvil_craft`.
- Page: Jobs -> Auto anvil (bot, anvil spot "Anvil is the block the bot looks at" (an anvil, or the block it should stand on), orders with a preview of the books found, XP estimate, output). Role page "anvil".

Tests: `node --test test/` (fake 26.1 anvil: ignored clicks, anvil breaking, too few levels, batches from the named chest, storage chests).

## 1.0.1: working while short of books
The owner (2026-12-14, Fortune XII x2 with 22 Fortune III): with "wait" it now combines everything there is as high as it goes before waiting (`plan.nextTake`: books that pair, lowest level first), so fewer, higher books take less room. When the inventory is full mid-pass, books that don't pair with the level it's taking go into storage (dumpchest). At the end combined books (work penalty > 0) go into storage and untouched ones back to the enchantment's chest. Books stored mid-pass pair up on the next check once the storage bot has sorted them; the normal plan uses them (higher books first) when enough books exist.

## 1.1.0: other plugins use the anvil (kits)
- `src/anvil.js` moved into core (`ctx.lib.anvil`, core rc.51; the file is a shim). Core adds `placeItemAt` (shulker boxes) and `syncInventory(bot, w)`, which the runner uses. Book prices (`bookMult`, `pointsForLevel`) and the storage index read (`trade.chests.indexRows`) are in core too.
- `shared.anvil` (version 2): `request(name, level, count, { requester })` queues a book order (an open one for the same book and requester is reused), `orderStatus(id)`, `borrow(owner)` lends the bot between orders (null while an order runs; queued orders wait until `release()`), `lentTo()`, `config()`, `running()`, `botId()`. Orders show "(for Kits)". The kits job may share the bot.

## 1.1.2: combat rules handed over while lent
- While another plugin borrows the bot (kits), the Auto anvil takes its own Kill Aura override
  off, so the XP farm's rules decide when the kits job farms XP (the owner: the bot wasn't swinging
  its sword). They come back when the bot is returned.

## 1.1.3
borrow() refuses while the Auto anvil has an order ready to run, so a borrower (kits) can't keep the bot while it waits for books this anvil should make.

## 1.2.0
shared.anvil.makeOn(bot, botId, { name, level, count, requester, config }) runs a book order with this plugin's code on another plugin's bot (kits bots make their own books). The order is kept in the list with assignedTo, so the Auto anvil's bot never takes it. config overrides settings (its own anvil spot; output "keep" leaves the book in that bot's inventory).

## 1.2.1
makeOn never reuses an assigned order that already made all its books; it closes it and starts a new one (or raises the count of an unfinished one).

## 1.2.2
makeOn keeps the job in the caller's record (record/save), never in this order list; old assigned orders from kits 1.1.0-1.1.4 are removed at startup.

## 1.2.4
A wrong anvil result is tried again up to 3 times with a short pause before it fails the book. A test server swaps in the past-the-maximum result a moment after vanilla shows its own (Protection IV + IV first read as IV), which made kits wait 10 minutes each time.

## 1.2.5
Output "keep" (makeOn, kits): books of the target level it already carries, and the ones it keeps, no longer count as the next book. Kits asked for 3 Protection VI, it made one and counted it three times, so the kit kept asking for more.


## 1.2.7
It never farms XP for vanilla's guess any more (the owner: it said it needed 109 levels, which this server doesn't ask). A price the anvil hasn't shown yet is read from the anvil first: both books go in, the server shows the price whether or not the bot can pay it, they come back out, the price is learned, and it farms to exactly that. Only learned prices are farmed for ahead of time, and `maxCost` is checked against the real price. A result the server hides while the bot lacks the levels counts as "needs levels", not "doesn't combine". Guesses (the dashboard's run estimate, messages) are held down to this server's price cap: the highest price it has shown for a combine vanilla would call "Too Expensive!" (30 so far).

## 1.2.6
Books the inventory showed but the server never handed over (a chest that half-answered a click) vanish when the anvil window opens. The order now gathers books again (up to 3 times) instead of failing with "the planned books don't pair up".

