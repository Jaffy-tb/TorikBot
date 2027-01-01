# Gathering

Sends bots out to mine and collect what you list, keeps them alive, and brings the haul home.

Open **Jobs → Gathering**, pick a bot, list resources (`diamond, iron, wood`), choose where to work and how the bot gets home, and press **Start gathering**. A job stays on through restarts, new logins and deaths until you stop it or its quantity is reached.

## Dig out a box

Under **Dig out a box** on the same page you give two corners, tick the bots and press **Start digging**. Any number of bots can share a box; each takes a part of its own.

- The blocks go home to the same chests as everything else the bots gather. A bot goes when its bag is full, and comes back.
- The box goes down layer by layer, so sand falls where nobody stands and water and lava lie open before anything beside them is dug. Liquid in the box is filled with cobblestone, dirt or the like, then dug. Blocks that hold back water or lava outside the box stay, and the page says so.
- Sand and gravel lying on top of the box are dug as well, since they would fall in.
- Chests, hoppers, spawners, beds and the like stay, and nothing in a keep-out zone of the **Zones** plugin is dug. Blocks that carry sand or gravel of such a zone stay as well.
- Within 96 blocks of the base a box only starts when "Dig here even though it's at my base" is ticked. If a bot finds out on the way that home is that close, the box stops. Outside the box nothing is dug or placed there, whether ticked or not.
- Bots walk in and out over stairs along the walls. At the end one bot takes them away and leaves with its home command. They stay when one of the bots has no such command.
- If bots in the box gathered something else before, they go back to it afterwards.

## Good to know

- **Near home** (96 blocks around the home spot, the place `/home` leads to, or a dump chest) the bot only walks. It doesn't dig its way, build, or throw anything away there.
- **Only what you asked for goes home** (`onlyWanted`, on by default): the resources of the job, or just the item a request asks for. Everything else, other ores too, is thrown away at the mine. Shut in by rock, the bot digs a short gap to throw it into. What it can't get rid of stays on the bot until it is out again. The bot keeps its gear (of swords, bows, fishing rods and armour only the best ordinary one, or what it wears), its food (raw food goes home to be cooked when it has something ready to eat), a few building blocks and "Also keep these items". Named items and keys can't be got again, so they do go home.
- **Full bags**: as soon as it has enough of what it mines, the bot puts one in every free slot, so nothing else can fill the bag, and goes home when those stacks are full. It goes earlier when it runs out of food or tools, when "Go home after this many items" is set, and after a close call with 256 or more items on board.
- With `onlyWanted` switched off, other finds go home as well, and only **junk** is thrown away. That list is on the page (`junkItems`) and starts with the usual stone, dirt, sand, seeds and sticks. With **Storage** and its trash rules switched on, a rule's limit then counts for that item instead of the list: under the limit it rides along up to what is missing, over it, it is junk.
- **X-ray** digs straight to ore it can't see. **Legit** only takes blocks that touch air.
- With **Auto eat**, **Drop inventory**, **Storage**, **Auto anvil**, **Controller**, **Combat & safety** or **Zones** installed it works together with them. None of them is required.
- What Combat & safety switches on by itself while a bot gathers is shown on the Gathering page. Some of it can get a bot banned on servers with an anticheat; switch it off on the Combat & safety page there.
- It doesn't dig away the block it stands on when the drop below would hurt, and gets down from trees in short drops.
- Sand and gravel: it doesn't open a block when loose blocks would come down on its head, waits until what it loosened has landed before it goes there, and digs itself out at once when it gets buried.
- **The Nether** (`nether`, on by default): for what is only found there (quartz, glowstone, soul sand, netherrack, blackstone, ancient debris and so on) the bot goes over by itself. From storage it takes ten obsidian, something to light a portal with, and a piece of golden armor for the piglins. Then it teleports away from the base with the random teleport command, or walks away where there is none. A lit portal near there is used. Otherwise it builds one inside solid rock; obsidian it doesn't have it mines, or makes from lava with one bucket of water. Home it goes by the home command, or back through the portal. If your server has a command for the Nether, put it in `netherCommand`. A list with things from both worlds stays in the overworld; requests for several things do one world after the other.
- **Long ways**: with "Glide on long trips" ticked in Settings → General → Flying (core rc.192) the bot glides to a work place 200 blocks away or further, and back when it walks home. It takes an elytra and rockets out of storage for that.
- A request for something the bot has no tool for ends at once and names the tool it needs. Its own job fetches one from home, or asks for one.
- Teleport commands with coordinates in them are refused by core. Use a named home or warp.

## How it is built

| File | Part |
| --- | --- |
| `index.js` | Routes, role, and the functions other plugins call |
| `src/service.js` | All bots: start, stop, pause, requests, picking work up again |
| `src/job.js` | One bot's loop: look at the situation, do the most pressing thing |
| `src/run.js` | Interrupting whatever a bot is doing |
| `src/scout.js` | Remembers where wanted blocks are; follows block changes instead of searching again |
| `src/burrow.js` | Digs towards a target one step at a time, without a path search |
| `src/boxes.js`, `src/site.js`, `src/dig.js` | Boxes to dig out: what is saved, how bots share one, one bot digging |
| `src/legs.js` | Walking with the mineflayer-pathfinder library |
| `src/digger.js`, `src/tools.js`, `src/terrain.js` | Breaking blocks, choosing tools, judging what is safe |
| `src/guard.js`, `src/escape.js` | Noticing danger, and getting out of it |
| `src/nether.js`, `src/portal.js`, `src/lava-pool.js` | To the Nether and back, building and lighting a portal, obsidian from lava |
| `src/trips.js`, `src/base.js` | Teleports, home, unloading, restocking |
| `src/loot.js`, `src/pack.js` | Drops and the inventory |
| `src/catalog.js`, `src/settings.js` | Resource names, settings and storage |

## Tests

`npm test` in this folder. The tests start a small server of their own and connect a real bot to it. They need core's packages; set `TORIKBOT_CORE` if core isn't in `../../core`.
