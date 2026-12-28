# Smelting plugin (TorikBot)

Smelts items from storage in your furnaces, blast furnaces and smokers. Page: **Jobs → Smelting**.

## Rules
- **Always smelt all** of an item (e.g. all raw iron). Uses every plain stack in storage.
- **Keep N** of an item in the system (e.g. 1000 glass). Counts Storage + Drop-Off chests and what's already in the furnaces, and smelts the input (sand or red sand, or one you pick) when it is below.
- **One-off order**: smelt N (e.g. 100 stone from cobblestone). Shows loaded / collected and finishes by itself.

Orders go first (oldest first), then keep-stock rules, then always-smelt rules.

## Which bot smelts
**Smelting bot** at the top of the page: the storage bot (default) or any other bot. A bot that already has another job (fishing, gathering, crafting, ...) is greyed out; the smelting bot shows the Smelting job.
- **Storage bot:** each run is a `smelt_cycle` task in its queue, between sorting jobs, with the storage plugin's own verified clicks.
- **Another bot:** runs on its own (Stop button stops it). It walks to the storage chests itself, takes the input and fuel, and reports each chest's live contents to the storage plugin before closing it (storage 1.18.0+, `reportContents`), so the counts stay right. If a run fails it puts what it carries into the dumpchest. Keeps its tools, armour and hand food.

## Where input and fuel come from
Top of the page: **the whole storage network** (default: the storage index says which Storage chests hold the input and fuel, the bot goes to those chests), or **one chest** you pick from the chest list (any role, e.g. a supply chest next to the furnaces; needs storage 1.18.0+). Either way each chest's index is rewritten as soon as the bot takes from it.

## How a run works
The **storage bot** does the work, as a `smelt_cycle` task on its queue, so it never runs at the same time as sorting or a delivery. Automatic runs start when the queue is idle and there is work (every "look for work" seconds); **Run now** queues one straight away.

1. Empties its own inventory into storage if needed.
2. Takes the input and fuel out of Storage chests (plain items only: no custom name, lore or enchantments). Each chest's index is rewritten from the open chest before it closes, so Item Storage stays accurate.
3. Visits furnaces: takes out what's smelted (shift-click), loads input (up to "most items per furnace"), tops up fuel for everything in it.
4. Puts the smelted items and any leftovers into the chest named `dumpchest` (setting), where the storage bot sorts them. If that fails or it's full, they go straight into storage.

A furnace is only visited when it gets a new load, needs fuel, is finished (or has been running longer than "collect part-done furnaces after"), or hasn't been looked at yet.

## Furnaces
**Find furnaces** adds every furnace, blast furnace and smoker within the radius of the storage bot. You can also add one by coordinates, turn one off, or remove it. Blast furnaces only take ores, raw metal and iron/gold gear; smokers only take food; both are used first for those because they are twice as fast. A furnace that's been broken is turned off automatically.

## Fuel
Tick the fuels to use; they're used in the listed order: coal, charcoal, block of coal, blaze rod, dried kelp block, planks, logs. The bot carries just enough for what's in each furnace.

## Needs
Storage plugin **1.17.0 or newer**, switched on (it provides `globalThis.TorikBotShared.storage`). No core changes.

## Settings keys
`smelting_config`, `smelting_rules`, `smelting_furnaces`, `smelting_status` in core's settings table.

1.4.1: loading an idle furnace lights it and the server burns its fuel piece at once, so the fuel slot read empty right after loading and every run reported "has no fuel (none of your fuels were in storage)" with 595 coal in storage. The fuel seen before loading now counts, the burning piece is remembered (state.burn) so running furnaces get no needless fuel visits, and a real shortfall says whether storage has fuel.
