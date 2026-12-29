# Gathering

Sends bots out to mine and collect what you list, keeps them alive, and brings the haul home.

Open **Jobs → Gathering**, pick a bot, list resources (`diamond, iron, wood`), choose where to work and how the bot gets home, and press **Start gathering**. A job stays on through restarts, new logins and deaths until you stop it or its quantity is reached.

## Good to know

- **Near home** (96 blocks around the home spot, the place `/home` leads to, or a dump chest) the bot only walks. It doesn't dig its way, build, or throw anything away there.
- **Junk** is thrown away at the mine and not taken home. The list is on the page (`junkItems`) and starts with the usual stone, dirt, sand, seeds and sticks. Shut in by rock, the bot digs a short gap to throw it into. Junk it can't get rid of stays on the bot until it is out again. Never junk: what the bot is told to gather, gear, food for the road, named items, keys and "Also keep these items".
- With **Storage** and its trash rules switched on, a rule's limit counts for that item instead of the junk list. While stock is under the limit it rides along on a trip home, up to what is missing; over it, it is junk. Such stone never causes a trip.
- Anything else the bot comes across, other ores for example, goes home.
- **X-ray** digs straight to ore it can't see. **Legit** only takes blocks that touch air.
- With **Auto eat**, **Drop inventory**, **Storage**, **Auto anvil**, **Controller**, **Combat & safety** or **Zones** installed it works together with them. None of them is required.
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
| `src/legs.js` | Walking with the mineflayer-pathfinder library |
| `src/digger.js`, `src/tools.js`, `src/terrain.js` | Breaking blocks, choosing tools, judging what is safe |
| `src/guard.js`, `src/escape.js` | Noticing danger, and getting out of it |
| `src/trips.js`, `src/base.js` | Teleports, home, unloading, restocking |
| `src/loot.js`, `src/pack.js` | Drops and the inventory |
| `src/catalog.js`, `src/settings.js` | Resource names, settings and storage |

## Tests

`npm test` in this folder. The tests start a small server of their own and connect a real bot to it. They need core's packages; set `TORIKBOT_CORE` if core isn't in `../../core`.
