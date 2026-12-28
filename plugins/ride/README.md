# Ride (TorikBot plugin)

Bots get into a nearby minecart or boat and sit there, for example to load a flying machine.

On the **Ride** page (or the bot's own Ride menu while it's set to keep seated):
- **Sit now**: get into the best vehicle within 16 blocks once.
- **Keep seated**: stay seated. If the bot is knocked out of its seat, dies, or reconnects, it gets back into a vehicle (checks every 3 s, waits 10 s after a failed try).
- **Stand up**: get out and stop.

Rideable: plain minecarts (1 seat), boats and rafts (2 seats), chest boats (1 seat). Chest, hopper and other minecarts are skipped. Empty vehicles are picked first, then ones with a free seat, nearest first. The bot walks over if it's more than 3 blocks away, and only reports success once the server has seated it. What it sits in, or why it couldn't, is written to the bot's console.

The storage bot can't sit, because it has to walk to its chests.

Tests: `npm test` (Node 22+).
