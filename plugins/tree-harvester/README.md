# Tree harvester

Bots cut whole natural trees, forest after forest, and bring the wood home or sell it.

- **What it cuts.** Logs that stand on natural ground, carry leaves that grew there and have nothing built beside their foot. Cabins, pillars, stripped logs and trees with placed leaves stay. Kinds of trees can be picked.
- **How.** From the bottom up. High logs are reached by clearing leaves and building steps, which it takes away again. Within 96 blocks of home it only cuts what it can reach and changes nothing else. Tree bots never take the same tree.
- **Axe.** The best one it carries, or by hand. For servers with special axes: give a part of the axe's name, and it is preferred (or the only one used). An axe that fells the whole tree is noticed by itself.
- **Wood.** With a full inventory the wood goes home (Drop inventory, or the chests on the Your chests page) or is sold with the server's command, one stack in the hand at a time. Wood the server refuses goes home, and is offered again after a day.
- **Next forest.** With a random teleport command it leaves when nothing is left. Without one it walks on.
- It waits while Combat & safety has the bot, pauses for other jobs and finishes the tree it was called away from.

Gathering also collects wood, as a set number of logs among other things and for other jobs' requests. It is separate on purpose.

Files: `src/trees.js` (what a tree is), `src/runner.js` (one bot), `src/walking.js` (walking and steps), `src/pack.js`, `src/selling.js`, `src/settings.js`.

Tests: `npm test` here. They use Gathering's small test server with a real bot (`plugins/gathering/test/support`).
