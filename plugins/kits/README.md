# Kits (TorikBot plugin)

Order enchanted gear, or whole kits packed in a shulker box (the owner, 2026-12-15).

- **Gear preset**: one piece of armour, a tool or a weapon (vanilla, or ProjectE dark/red matter gear) and the enchantments it should get, SuperEnchants ones included.
- **Kit**: gear presets plus extras (food, totems, anything plain from storage), up to 27 slots, and the shulker box colour.
- **Order**: a kit (it arrives packed in a shulker box) or one gear preset on its own, N times. The order keeps a copy of the preset as it was.

Needs core rc.51, Auto anvil 1.1.0 (it works on the anvil's bot at the anvil's anvil, borrowing the bot between the anvil's own orders), storage 1.21.2 (ProjectE items by key), crafting 1.5.0 (ProjectE recipes), and the XP farm (levels for the anvil).

## What a run does
1. **Check** (no walking): plain gear, books and extras in storage? Missing gear goes to `shared.crafting.request(item, n, { requester: "kits" })` (ProjectE red matter gear too: the crafting table makes it from red matter and a fresh dark matter piece). Missing books of level II and up go to `shared.anvil.request(name, level, n, { requester: "Kits" })` (the Auto anvil combines the librarian's books). Level I books nobody has are reported (add the enchantment to the librarian's list). An empty shulker box is asked of crafting. The order then waits (`checkMinutes`) and the next one runs.
2. **Borrow** the Auto anvil's bot (`shared.anvil.borrow("Kits")`, only between the anvil's orders). Its XP farm job pauses meanwhile.
3. **Per piece**: take a plain piece (`fresh`: no enchantments) and its books (the enchantment's chest when the Auto anvil saw that book there, else storage), plan the cheapest order (`src/order.js`: all ways to merge the books into a tree, fewest XP points, no step over `limit` levels), and run it at the anvil: farm XP up to each step's price with the XP farm, shift-click left + right into the anvil (core `anvil.combine`), check the result has exactly the expected enchantments. The anvil's real price wins over the estimate (it farms more and tries again).
4. **Single gear**: into the output (chest or the dumpchest). **Kit**: take the extras (exact amounts), place the shulker box at the packing spot, fill it by kind and count (the bot's own food and tools stay with it), break it with a pickaxe if it has one, pick it up, and put it into the output.

The bot's own gear is never used: a carried piece belongs to the order only when the order recorded it (`order.wip`: "item|enchantments" after each anvil step), and plain pieces only beyond what the bot already carried. If the anvil shows no result for a book on a piece (stock ProjectE refuses enchanting matter gear; a test server allows it), the piece goes in without those books and the order says so.

## Data
Settings `kits_config`, `kits_running`, `kits_gear`, `kits_kits`, `kits_orders`, `kits_asks` (open crafting/anvil requests), `kits_found`. Reads `anvil_chest_seen`, `librarian_registry`, `librarian_config`, `librarian_found`, `anvil_found`.

Page: Jobs → Kits. Job `TorikBotShared.jobs.kits` (on-demand, on the Auto anvil's bot).

Tests: `node --test test/` (the planner, ProjectE item keys, presets and kit size, a fake anvil that merges any two items, the bot's own sword left alone, shulker packing).

## 1.0.1: no limit on enchantments per piece
The owner (2026-12-15): presets take any number of enchantments. Up to 10 books the planner tries every merge tree; more books use a balanced tournament (each book through the anvil at most ceil(log2(n+1)) times; instant for any number). Books that don't all fit in the inventory come in batches: it takes what fits, puts those on, then takes the rest. With many enchantments a 39-level step limit is usually too low: set it to 0 when the server has no "Too Expensive!" limit.

## 1.0.2: red and dark matter as a test server makes them (needs core rc.52)
- Red and dark matter are renamed paper with plugin data, and matter gear is netherite. Core
  rc.52 recognises them by their ProjectE id, else by their name on the right base item.
- Red matter tools: red matter head, dark matter sticks. Dark matter tools: dark matter head,
  diamonds as sticks. Armour: the vanilla shapes in red or dark matter.
- Red and dark matter are never crafted. They are taken from storage, and the order waits when
  there aren't enough.

## 1.0.3: books in the enchantment chests count
- Every chest any bot closes (core containers events, core rc.50+) that holds enchanted books
  and is named after an enchantment is remembered with its books (settings kits_book_chests).
  A kit counts those books, the newest of that record and the Auto anvil's.
- A chest no bot has looked into yet counts by the librarian's fill for its level I books, so a
  full "Critical" chest no longer reads as "1 Critical I book missing". The bot goes there to
  take one, and the record corrects itself when it opens the chest.

## 1.0.4: a full inventory is emptied, not a failure
- Before a piece (and when no book fits), the bot puts everything the order doesn't need into
  the dumpchest: it keeps tools, weapons, armour and other gear, food, totems, anvils, shulker
  boxes, and this order's pieces, books and kit extras. It fails only if it's still full after.
- Leftover books always go to the dumpchest, even when kits go to an output chest.

## 1.0.5: "couldn't take a book" says why
- The error names what the enchantment chest holds when the bot opened it (e.g. "the
  "Critical" chest holds 20 Critical II, no Critical I"), or why it couldn't open it, and
  whether storage had one. The bot needs 2 free slots at the chest.

## 1.0.6: SuperEnchants books (needs core rc.58)
- SuperEnchants keeps its enchantments in the item's plugin data ("superenchants:enchantments"),
  not as enchantments. Core rc.58 reads them, so a Critical book in the "Critical" chest is found.
- One-level enchantments show without a number: "Critical", "Silk Touch".

## 1.0.7: small batches when the inventory is tight
- The piece plus one book is enough to go on: the bot takes the books that fit (down to the
  last free slot), puts them on at the anvil, and fetches the next ones. Books for the order's
  other pieces go back to the dumpchest if that's what makes room.

## 1.0.8: spare red matter gear goes back to storage
- Unenchanted red/dark matter gear the bot carries beyond what the current order still needs
  (e.g. swords left over from crafting) goes into the dumpchest when it needs room. The bot's
  own gear (enchanted) and the order's pieces stay.

## 1.0.9: started pieces in storage are finished first
- A piece in storage whose enchantments are all ones the preset wants, at the preset's levels
  (a started or finished piece), counts as the gear: the bot takes the one with the most
  enchantments and adds only what's missing. Pieces with a different level or an extra
  enchantment aren't used. Plain gear and crafting come after.

## 1.0.10: books first from the chest or from storage
- Settings → "Take books first from": the enchantment's own chest (default) or the storage
  network. The other one is tried next.

## 1.0.11: books go straight onto the piece
- By default every book goes onto the piece one at a time, never book onto book, dearest book
  first (the piece's penalty is lowest then). Settings → "Combine books with each other first"
  brings back merging (fewer XP levels in total).
- If one at a time would put a step over the level limit (the penalty doubles each step, so
  past about 5 books at 39), it combines books after all and says so in the estimate and log.
  Set the level limit to 0 if the server has no "Too Expensive!" cap.

## 1.0.12: never falls back to combining books
- a test server makes a different book when two SuperEnchants books are combined ("the anvil
  would make a different book"), so with combining off the bot never merges books, even when
  one at a time goes over the level limit. Such a plan stops before spending XP and says to set
  "most levels for one step" to 0 if the server has no "Too Expensive!" cap. Books merged by
  1.0.11 go back to storage as leftovers.

## 1.0.13: the bot line says what it's doing
- "using the anvil" was shown whenever the kits job had the anvil's bot, also while it farmed XP.
  Now: "farming XP at the XP farm", "at the anvil" or "on a kits order". The farming line says
  the level it started at instead of a stale "now".

## 1.0.14: restarts don't fail orders
- An order stopped by TorikBot stopping, the bot leaving or the XP farm stopping goes back to the
  queue with its books and piece and carries on where it was. At startup, orders an older version
  marked failed for those reasons are put back in the queue too.

## 1.0.15: finished gear really goes into the output chest
The hand-over step counted the piece once before clicking it, which used up its one-item allowance, so nothing was clicked and the order still said done. It now hands over exactly one matching sword, tool, armour piece or kit box, however often the chest window asks. Anything already left behind in the bot from before has to be taken out by hand.

## 1.0.16: red matter gear's own enchantments (needs core rc.59)
Red matter tools and armour come out of the table already enchanted (pickaxe, axe and shovel Efficiency VI; helmet Protection IV, Aqua Affinity, Respiration III; chestplate, leggings and boots Protection IV). Those pieces now count as fresh gear, no books are bought for levels they already have, and a higher book (Efficiency X) still goes on.

## 1.0.17: no anvil level limit (a test server caps prices)
A test server never says "Too Expensive!"; it caps what one anvil step costs. "Most levels for one step" now defaults to 0 (a saved 39 from before becomes 0 once), and a new setting, "The server's highest anvil price" (default 39), caps the estimates and how far the bot farms XP for a step. If the anvil asks more, the bot farms to the real price and raises that setting. Orders that failed on the old limit are queued again at startup.

## 1.0.18: shows what Kill Aura is doing while it farms XP
While Kits farms XP, the status adds Combat's view: what Kill Aura is doing ("hitting zombie", "no mob it may hit in reach", "waiting: a anvil window is open", "couldn't hold netherite_axe ..."), whether it's on and which plugins set it, and the hit count. Needs combat 1.6.4 for the full line.

## 1.0.19: uses the matter gear it's carrying
When crafting runs on the kits bot, the red matter pieces it makes stay in the bot's inventory. Kits only counted pieces in storage, so it kept asking crafting for more. Fresh matter gear in the inventory now counts, and it's used for the order (matter gear is never treated as the bot's own).

## 1.0.21: gives the anvil bot back while it waits
An order waiting for books (or retrying later) kept the anvil bot borrowed, so the Auto anvil never made the books it was waiting for. Kits now gives the bot back unless an order finished and the next one is ready to run; with anvil 1.1.3 the anvil's own due orders run first.

## 1.0.22: helper bots share the work
Settings → Helper bots: tick extra bots. Each helper takes a piece whose gear and books are ready (it never orders anything; the main bot does), enchants it at the Auto anvil's anvil and puts it in storage; the Auto anvil's bot takes finished pieces from storage, packs kits and delivers. Pieces are claimed so no two bots work on the same one. Only one bot at a time farms at an XP farm stand spot and uses the anvil, so they never fight over mobs or XP; a helper with its own stand spot (XP farm page) farms at the same time. A helper with no XP farm settings takes the main bot's (XP farm 1.3.2).

## 1.0.23: a book storage only thinks it has
Books are taken only from the chests the index says hold that exact book (before: the 20 nearest chests with any enchanted book, so a Fortune VII further away was "not found"). If it still isn't there, the Auto anvil is asked to make one (the owner), and the book isn't counted again until more of it shows up, so the order waits for the anvil instead of retrying the same chests.

## 1.0.24: says what waiting orders wait for
The status line lists each waiting order with its reason ("#12 Bot Kit: the Auto anvil is making Protection VI ..."), not just the names.

## 1.1.0: its own bot, never the Auto anvil's (needs anvil 1.2.0, XP farm 1.3.3)
The owner: kits must not take over the Auto anvil job. Kits now has its own bot and anvil (Settings: Kits bot, Kits anvil; the anvil spot and XP farm settings are first copied from the Auto anvil). It never borrows the Auto anvil's bot. Books of level II and up are made by the kits bot itself with the Auto anvil plugin's code (makeOn), so kits need no input from the Auto anvil's bot, which keeps doing its own orders.

## 1.1.1
A waiting order shows what the book making said (e.g. "3 Protection VI: not enough Protection books yet: 6 more Protection IV needed") instead of only "to make at the anvil".

## 1.1.2
Waiting orders are looked at again as soon as Kits starts (after a restart or update), so the new reason shows at once.

## 1.1.3
Fixes 1.1.1/1.1.2: a variable named like the kit counter hid it, so a finished kit did not count up. While the bot makes books the order says "making 3 Protection VI at the anvil".

## 1.1.4
A book order the anvil code calls done but whose books the bot does not carry no longer counts as made (it makes them again instead of waiting forever). Helper bots keep a finished piece (still claimed) until the dumpchest takes it, trying every 30 s.

## 1.1.5
Book jobs are kits' own (settings kits_books): nothing goes into the Auto anvil's order list any more. The kits bot runs the anvil plugin's code on itself and keeps the record.

## 1.1.6
Gear and started pieces are taken only from the chests the index says hold them (a helper failed "couldn't take a plain Red Matter Sword from storage" for hours). A helper that fails on a piece leaves it alone for 10 minutes, so it no longer keeps re-claiming it while the main bot waits for it.

## 1.1.7
Gear packed in shulker boxes counts, and the storage bot is asked to unpack a box when no loose piece is left (the owner: 26 Red Matter Swords in storage, none loose). "couldn't take a plain X" now says what the index has. A started piece the bot carries but the order lost track of is used again.

## 1.1.8
- Started and finished red matter pieces in storage are found (they were invisible once enchanted), so the main bot sees a helper's finished piece and partly enchanted pieces get used.
- Partly enchanted pieces packed in shulker boxes count too; the bot asks storage to unpack one before taking it.
- Helpers no longer overwrite the order's message, so the main bot's waiting reason shows; the waiting line also says what each helper is doing.

## 1.1.9
Helpers only work on pieces that still need enchanting. A finished piece already in storage covers one of the order's pieces, so a helper no longer takes finished swords and axes out of storage and puts them straight back (14 times in a day), and the main bot finds them where it expects. One "put the finished ..." line per piece instead of two.


## 1.1.10
When no started piece could be taken, the log says what the chests really held of that item.

## 1.1.11
Started and finished pieces with vanilla enchantments (Fortune, Protection, Sharpness...) are taken from storage again. Core only matches a ProjectE key while the piece has no vanilla enchantments, so the bot opened the chest, found "nothing", and the order waited forever on a shovel (8 finished Bot Shovels sat in storage) or a new piece got made (10 finished Bot Swords piled up). It now takes them by the base item and checks the key itself.


## 1.1.12
Plain gear is counted by kits' own rule: no enchantments beyond the ones the piece is crafted with, SuperEnchants included. Storage counted a red matter chestplate carrying only SuperEnchants as plain, so the order never asked crafting for one and kept failing with "couldn't take a plain Red Matter Chestplate".


## 1.1.13
A helper also counts the finished pieces the main bot already carries for the order (its record), so after a restart it no longer makes a second axe while the main bot holds one.


## 1.1.14
Kit #4 went out as someone else's full shulker box while the bot kept all 8 pieces: the server doesn't always send what is inside a box, so a full one looked empty. Kits now takes only boxes in slots storage knows nothing about (no shulker_contents record), and after placing the box it checks the box really is empty. If it isn't, the bot breaks it, gives it back to the dumpchest and takes another, and never delivers it as the kit.


## 1.1.15
Started or finished pieces the bot carries that no order owns are taken into the order before it works out what's missing. Before, only the piece step did that, so an order that wanted a book it couldn't make (Fortune VII) waited forever while the bot held a finished pickaxe.


## 1.1.16
The server not answering a click (a chest or the anvil "didn't open", a window that closed by itself, a path that took too long) puts the order back in the queue to carry on, up to 8 times in a row, instead of failing it. Order 8 failed on its last piece over one unanswered anvil click.


## 1.1.17
A crafting or anvil order that failed because the server was slow ("the window closed", a chest that didn't open) is asked again after 2 minutes instead of 30.


## 1.1.18
Also counted as the server or connection being slow: "invalid operation" (Mineflayer's click check during a connection drop), a VPN that refused the connection, a disconnect. Crafting order #381 stopped on one during a VPN drop and kits would have waited 30 minutes.


1.1.19: a kits bot (main or helper) that is more than 200 blocks from the kits anvil goes back first with the Auto anvil's return command (or /home), at most every 2 minutes, and waits saying where it is while it's still away. Before, a helper that respawned at an RTP spot spent an hour failing to take pieces from storage chests it couldn't see.


1.1.20: "No path to the goal!" (and other interrupted walks) count as passing trouble: the order goes back in the queue and tries again (up to 8 in a row) instead of failing. the owner's 10-kit order failed at 3/10 on one blocked walk to the anvil.

1.1.21: when making books at the anvil stops on passing trouble (the server didn't answer the click), the order tries again after 1 minute instead of the "check every" minutes (it waited 10 minutes each time).

1.1.22: a kits bot waiting for another to finish at the XP farm walks over to the dumpchest instead of waiting next to the farm. XP orbs go to the nearest player, and the anvil is 3 blocks from the farm spot: the main bot took the orbs while the helper farmed for 25 minutes and stayed at level 0.

1.1.23: before placing an anvil, a kits bot breaks a small block on the anvil spot (a head, flower, torch, snow, carpet, button and the like; never a real block). A player_head sat on the spot and no bot could place an anvil for 20+ minutes.

1.1.24: packing a kit, the bot checks the shulker box really broke and digs again (3 tries) if the server ignored it, then walks to where the dropped box actually is, for up to ~25 s. Order 17 failed with the box 'broken' but never picked up.

1.1.25: wording only. A refused anvil step on a piece said the enchant 'goes in without it', but the order comes back to that piece before packing (kits 18 and 24 got Protection VI on the second try). It now says it tries again.

1.1.37: with no plain empty shulker box in storage, the kits bot uses an empty box that has a name (such as "Starter Kit" or "Food"). Plain boxes always go first, then named boxes with "kit" in the name, then the other named ones. A named box is taken only when its storage row shows nothing inside and storage has no record of contents for that slot, and it is opened and checked before packing as every box is (one that isn't empty goes back to storage). The finished kit keeps the box's name; the regear, the finished-kits count and the delivery go by colour and contents, so it still counts as a finished kit. Storage's compaction only ever uses plain boxes, so the named ones stay for kits. Setting: "Use an empty shulker box that has a name" on the Kits page (on by default).

1.1.40: a kit no longer waits for ever for a book or an extra that can't be had (the owner, 2026-12-30: the only librarian with Overload was sold out for days and every kit waited for it).

- What the orders lack is kept in the setting `kits_missing`, for all orders together, with the time it went missing (`src/missing.js`). After `leaveOutMinutes` (60) without progress a kit is made without it, and the next kits don't wait again. Books that keep coming in start the time again, and an anvil run stopped by a slow server or a restart doesn't count.
- Not for a must. Each enchantment and extra of a preset has a "Must have" tick. Not set yet, these are a must: Protection, Sharpness, Power, Efficiency, Unbreaking, Mending, Fortune, Silk Touch and totems. The ticks on the preset as it is now count, also for orders that are waiting. Gear and the shulker box are always waited for, a piece never loses its last enchantment, and a kit never ends up empty.
- An extra there is too little of goes in with what there is.
- Kits page: "Missing right now" lists what is missing, since when, why (sold out, not on the librarian's list, nobody sells it) and what that means for the kits. "Don't wait for it" ends the wait. The order says what it went without. Settings: "Make a kit without what can't be had for a while" (on) and how long to wait first.
- When it turns up before the kit is packed it still goes in. A started piece in storage that has the enchantment is still used.
- `order.without` = what the kit being made goes without (the helper bots go by it), `order.leftOut` = what the finished ones went without.
- Also: a preset without enchantments (or with only what the gear is crafted with) can be made, before it ended in "no room for its books". And in an order for several kits, a helper's pieces for the second kit and later are seen again.

1.1.41: an order goes by the "Must have" ticks of the preset it was made from. Presets and kits get a `uid` when something is ordered, and the order's copy has it too. An order from another copy of TorikBot carries that copy's preset ids, which here can belong to another preset; such an order goes by the ticks in its own copy.

1.1.42: only books that are really missing are reported.
- New setting `kits_needs` = `{ at, books: [{ name, level, n, ones, waited }] }`, for all open orders together and the kit each makes next, level I books too. `n` = books of that level still missing after everything carried, in storage and in the enchantment's chest; `ones` = the same counted in level I books (a book of level k is worth 2^(k-1)); `waited` false = kits go without it for now. The librarian can buy just these first.
- The book jobs in `kits_books` are deleted once no open kit waits for the book or enough of them are there, also old ones at the start. They used to stay for good, so the librarian went on buying Overload with 27 of them in its chest. "N more X needed" is the real number for all open kits, before it was for one book. A job taken up again makes the number missing now, not the one from back then.

1.1.43: one order can't hold up the others for good any more. A helper had stored an axe for one order and the kits bot packed it into the next one; the first order then waited for that axe for ever, was looked at first every time, and no other order had a turn.
- A finished piece a helper stored for an order is kept for it: other orders and helpers neither count nor take it (the claim holds which piece it is, `k`).
- A stored piece that isn't in storage any more is made again: after 5 minutes, 10 if it was never seen there, 30 while it lies in the drop-off chest. Also when the bot can't take it three times in a row, and what a helper held that left the game more than 10 minutes ago. Claims of orders that are done or removed go at once.
- An order that can't go on (a helper is still making a piece, something couldn't be taken) rests for 30 seconds, longer each time up to 5 minutes, and the next order that can be made has its turn.
- Packing: a stack that topped up another one in the box was counted too low, so more could go in than the kit asks for.

1.1.44: a kits bot or helper whose VPN is changed goes on with the new connection at once. On a core older than rc.174 the new connection can be there before the old one has ended; the bot then went on with the old one, without an error, until Kits was started again.
