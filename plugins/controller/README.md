# Controller plugin

Lets one bot hold more than one job, and lets jobs ask each other for items.

## Strict and Auto bots (Utility → Controller)

- **Strict** (the default): the bot does exactly the one job you gave it. A fisher always fishes. It never takes requests and is never pulled away.
- **Auto**: the bot can hold one ongoing job (Fishing, Gathering or Mob farm) plus any on-demand jobs (Crafting, Smelting, Gathering requests). When an on-demand job has work, the bot pauses its ongoing job, goes home and runs Drop inventory's dump, does the work, then goes back to the ongoing job (a fisher walks back to its spot).

You still give jobs on each job's own page. The Controller page only sets Strict/Auto per bot, and whether an Auto bot takes gathering requests.

Two ongoing jobs never share a bot. Emerald trading and Librarian can't be paused yet, so they stay one job per bot.

## Requests

- **Crafting** short of an ingredient: blocks that drop it (cobblestone, coal, raw iron, logs, sand) go to a gathering bot; smelted items (iron ingots, glass, stone) become a smelting order. The order shows "Getting ingredients" and waits; the crafting bot goes back to its other job meanwhile. When the items reach storage, the order carries on.
- **Smelting** out of fuel: a gathering bot fetches coal. Smelting's own keep/all rules never send anyone for their input. A smelting order that crafting asked for may ask for its input (raw iron for iron ingots).
- **Gathering bots** that take requests: Auto bots whose job is Gathering, or Auto bots with "Gathering requests" ticked. They mine the item (after /rtp by default, or at their own Gathering spot), take it home to the dumpchest, then go back to what they were doing.

- **Buying** (1.1.0): what neither can get is bought from the server's shop by the crafting bot, if you switched that on on the Crafting page (Crafting 1.8.0). Its limits are there too.
- **What it's for** (1.2.0): a request may carry a `purpose`. For `"trade"` (to be sold to villagers) nothing is ever bought, nor anything further down its chain.

Loop guards: an item already in a request's chain is never asked for again in that chain; a chain is at most 3 long (setting); an open request for the same item is shared; an item whose request failed isn't asked for again for 10 minutes (setting).

## Shared API (`globalThis.TorikBotShared.controller`, version 1)

`allows(id, job)`, `mode(id)`, `jobsOf(id)`, `acquire(id, owner, {reason, dump})` → lease with `release()`, `busy(id)`, `hold(id, job)`, `request({kind, item, count, from, ref, chain, purpose})`, `supply({from, ref, items, chain, purpose})`, `need({kind: "fuel"|"input", item, count, ref})`, `status(ids)`, `routeFor(item, purpose)` ("gather", "smelt", "buy" or null), `gets(item)` (the same without "buy"), `dropBuys(ref)`.

Job plugins register `TorikBotShared.jobs[name] = { label, kind: "ongoing"|"on-demand", has(id), pause?(id), resume?(id, {back}) }`.

## Needs

Gathering 1.6.0, Fishing 1.6.0, Mob farm 1.1.0, Crafting 1.2.0, Smelting 1.3.0, Drop inventory 1.5.1. No core change.
