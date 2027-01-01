# Crafting plugin (TorikBot)

Tell it what to craft (Jobs → Crafting), one item or many at once. Orders run one after another, and those of the auto-crafting rules come last (see 1.10.0).

Where ingredients come from (Settings → Get ingredients from):
- **The whole storage network** (default, 1.1.0, needs storage 1.18.0): the crafting bot asks storage where the items are, walks to those storage chests, takes exactly what it needs, and before closing each chest hands its live contents to the storage plugin (`TorikBotShared.storage.reportContents`), so the storage counts are right straight away. Then it crafts at the crafting table nearest to it.
- **A supply chest**: the storage bot brings the ingredients to a Bring-To chest (steps 2-3 below).

How an order runs, round by round:
1. It plans the crafts from minecraft-data recipes, including in-between items (logs → planks → sticks → ...). Recipes that only differ by wood type (or similar) accept any of them, like the game's tags, so a chest can use mixed planks. Only plain items are used (no custom name, lore or enchantments).
2. The **storage bot** takes the ingredients out of storage and carries them to the **supply chest** (a Bring-To chest by a crafting table). This uses the storage plugin's own delivery task (storage 1.17.0 shared API `TorikBotShared.storage.deliver`), so the storage index drops as soon as each storage chest is emptied, and queued deliveries reserve their stock.
3. The **crafting bot** takes them from the supply chest, walks to the nearest crafting table (or the one you set) and crafts. Every click is checked against the server's real window contents; grid stacks are placed with number-key swaps where possible (no cursor).
4. It puts everything it made, plus leftovers, into the **dumpchest** (the storage Drop-Off chest), and the storage bot sorts it back in.

A round is sized to fit the crafting bot's free inventory and a single supply chest, so big orders take several rounds. If anything fails or you cancel, whatever the bot carries and whatever is left in the supply chest goes back into the dumpchest. The bot keeps its own gear (tools, weapons, armour, totem, shield, elytra, rod) and one plain food stack.

Setup:
- Storage plugin 1.17.0 or newer.
- Chest Manager: give a chest next to a crafting table the role **Bring-To** (use it only for crafting).
- Crafting page → Settings: choose the crafting bot (not the storage bot) and the supply chest.

API: `GET /api/crafting`, `GET /api/crafting/items`, `PUT /api/crafting/config`, `POST /api/crafting/preview {items:[{name,count}]}`, `POST /api/crafting/orders {items}`, `POST /api/crafting/orders/:id/cancel|retry`, `DELETE /api/crafting/orders/:id`, `POST /api/crafting/orders/clear`, `POST /api/crafting/pause {paused}`, `POST /api/crafting/empty-supply`.

Tests: `NODE_PATH=<a folder with mineflayer 4.39 installed>/node_modules node --test test/*.test.js`

## Auto-crafting rules (1.4.0)

Like the smelting plugin's rules, they run when nothing urgent is queued:
- **Craft all**: turn everything storage has into an item, keeping some of the ingredient back. Example: craft all diamonds into Blocks of Diamond, keep 640 diamonds.
- **Keep in stock**: keep N of an item in Storage + Drop-Off chests and craft the shortfall.

Keep-in-stock rules are checked first, then craft-all rules. Each check queues one order of up to 2000 items (marked "rule" in the queue). The order never uses the kept items, and when it's done the rule checks again. A rule only uses what storage has and never asks the controller for ingredients. After a failed order the rule rests 10 minutes. Rules are stored in the `crafting_rules` setting; the API is `POST /api/crafting/rules {type: all|keep, output, keep|target}`, `PUT /api/crafting/rules/:id {enabled, keep, target}` and `DELETE /api/crafting/rules/:id`.

## 1.5.0: ProjectE items
Items may be named by a ProjectE key ("projecte:red_matter_sword", or "Red Matter Sword" in the form). Core rc.51 `customItems` knows ProjectE's items (custom data `projecte:projecte_id`, else base item + custom_model_data) and its default crafting-table recipes (matter, fuels, dark/red matter tools and armour); the planner adds them to minecraft-data's. Storage 1.21.2 counts and finds them by key; the bot matches them by key in chests and the grid (core clicks). ProjectE wants an exact match for its items in recipes, so a red matter piece needs a fresh dark matter piece (one it just crafted is). Supply-chest mode stays plain items only.

## 1.5.1: requests that are no longer needed are cancelled
- A waiting order checks its open gathering/smelting requests against today's plan. Requests
  for things the order no longer needs (for example after core rc.52 dropped ProjectE's fuel
  recipes, an old red matter order kept waiting for popped chorus fruit) are cancelled, and the
  order plans again.

## 1.8.0: buying from the server's shop
Off until you tick it in Settings on the Crafting page. Needs the Shop plugin (with `TorikBotShared.shop`, version 1) and Controller 1.1.0.

What no bot can gather, smelt or craft (leather, for example) is then bought for orders and keep-in-stock rules. The crafting bot takes just enough of one item (diamond blocks unless you choose another) out of storage, sells it, buys what is missing, and puts it in the Drop-Off chest; the order goes on once it's sorted in. Craft-all rules never buy. You can also order such an item itself, or keep it in stock.

- **Always keep** (1,024): never sells below this many in storage. It's lower than what the Matter Condenser leaves (1,728), so the condenser can't use up everything purchases need.
- **A day** (64): sells at most this many a day, and spends at most what they are worth. All money counts, also what the bot already had. Before every purchase the bot checks the worst that click could cost: until it has seen what a click does, that's a full stack. If that doesn't fit in what is left of the limit, it doesn't click, and the order says how high the limit has to be.
- **Even if a bot could get them** and **Never**: lists of item names.
- Storage comes first: loose items, shulker boxes and what waits in a Drop-Off chest are all counted before anything is bought.
- **Trading with villagers:** what the Trading plugin sells for emeralds is never bought, nor anything it's made of. It follows the trades set up there by itself. The same item for something else may be bought, as much as that needs. A traded item ordered by hand or kept in stock by a rule counts as trading, because the trading bots would take it. What was bought or made for something else is left alone by the trading bots and by craft-all rules for a day.
- **Books** may have sugar cane bought, and **pumpkin or melon seeds** the pumpkins or melon slices, though bots could gather those (`MAY_BUY` in `src/purpose.js`).
- Leather is made from rabbit hide when buying that costs less.
- After a surprise, buying stops until you press Resume on the page: more came or more was paid than asked for, a sale brought far less than expected, or it can't tell whether something was paid for. It never tries again by itself.

A purchase is an order in the queue ("from the shop"), so it can be cancelled and survives a restart. `src/buying.js` decides and buys, `src/buy-api.js` is what the controller calls.

1.8.1: a server that shows the balance in whole coins can make it look like just enough when it isn't; the bot then sells one more instead of giving up.

1.8.2: the limit covers all money spent, checked against the worst case before each click. The first purchase of every order is the least the shop sells. The order shows how many really came and what was really paid (counted in the bag and by the balance). A surprise stops buying.

1.9.0: buying goes by what an order is for (`src/purpose.js`). Other plugins say it with `request(item, count, { requester, purpose: "trade" })` when something is to be sold to villagers. Needs Controller 1.2.0 and Trading 1.4.22 for all of it.

## 1.10.0: urgent orders go first
- Orders from people and other plugins (kits, librarian, anvil...) go before the orders of auto-crafting rules, oldest first. So do purchases for them.
- A rule's order is made in parts of about a minute. A part is a number of whole grids (64 crafts of most things), because a full stack goes into a grid slot with one swap and an odd amount takes many clicks. It starts with all the bot can carry, takes less if that lasts longer than 70 seconds, and goes back to more if the smaller part wasn't really quicker (1.10.1). Between two parts the bot steps aside for an urgent order, and carries on afterwards from what was made. Red matter for a rule goes on in the condenser meanwhile and is collected later.
- Rules still get done: after 5 minutes of only urgent orders, a rule gets one part. While orders merely wait for ingredients, rules go on too, but leave what those orders need.
- A round that is broken off (a restart, a crash, a lost connection) isn't made twice: the order remembers what the bot held before it, and what it made since then is counted once the bot is back.
- Switching a rule off or removing it also cancels its order that waits in line.

1.10.2: a shop that raises its price while the bot buys is followed: each try may cost 25% more than the last price, and never more than is left of the daily limit. It buys a stack at a time then, so a price that jumps costs at most what a stack was allowed to cost, and at one and a half times the starting price the purchase ends. While the price stays the same it buys more at once. When the shop still sold too few, the order makes what that is enough for and asks for the rest again later, at most five times.

`src/turns.js` decides who goes next.

## 1.11.0: Dark Matter from the Matter Condenser
Red Matter is made as before. Dark Matter can now be ordered, kept in stock by a rule, or asked for by another plugin too.

- The condenser builds the most valuable thing its contents can pay for together. In EMC, a diamond block is worth 73,728, Dark Matter 139,264 and Red Matter 466,944. So 6 blocks end as 3 Dark Matter (and about 3 diamonds' worth), and 7 would become Red Matter.
- A batch is therefore 2 diamond blocks for each Dark Matter, and 6 at most. The very first one is 2 blocks. Before it goes in, everything finished is taken out. Dark Matter and leftovers are taken out after every batch.
- An order that lacks Dark Matter (the handles of Red Matter tools, for example) has it made by an order of its own and waits for that, with or without the Controller plugin. Auto-crafting rules don't.
- "Diamond blocks the condenser always leaves in storage" counts for both.
- A batch that gives less Dark Matter than it should stops Dark Matter until you press Resume; Red Matter goes on. The other stops hold for both.

1.11.1: everything the condenser holds already counts, right before every click: the items inside and the EMC in the window's title, also EMC without items. The batch gets smaller so that the total stays below one Red Matter, and with too much there none goes in and the order says how much is inside. A title that shows no EMC means no Dark Matter batch.

1.11.2: the title's EMC and the items' value are added up, because the title can leave the items out (4 netherite scrap inside, "0 EMC" in the title). An item whose EMC the bot doesn't know means no Dark Matter batch, and the order names it. Red Matter works as before.

1.11.3: orders that wait for Dark Matter at the same time no longer count the same pieces in storage, so each one asks once, for all it is short of.
