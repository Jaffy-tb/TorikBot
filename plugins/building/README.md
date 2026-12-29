# Base building

Bots build a whole base together: storage rooms, trading halls, farms, furnace, brewing, enchanting and anvil rooms, joined by closed tunnels, in the sky, underground or on the ground. Or they build a schematic (`.litematic`, `.schem`, `.nbt`).

**Using it.** Jobs → Base building → New base. Add rooms, choose how to keep mobs out, set the place (where you'd stand in the doorway), tick bots, press Start. Tick more bots at any time.

**Spawnproofing.** Every plan is checked block by block before anything is placed: floors, furniture, tunnels and roofs. Blocks mobs can't spawn on (bottom slabs, glass), light, or both. This covers the game's own mobs. A server's custom mobs may ignore it.

**Getting there.** Take one bot to the build. It lets the others in with `/tpa` and `/tpaccept`, and one bot always stays there for that when storage is too far to walk to. Or set a command to the build, such as `/warp build`. Bots never save a home there: with a second home, many servers answer a plain `/home` with a list instead of a teleport, and every trip home needs that command.

**What it touches.** Bots dig and place only inside the build and up to 5 blocks around it (helper blocks, taken away at the end). Natural ground inside the build is dug out if you allow it. Anything somebody placed there before is left alone and listed on the page, and so are crops, sugar cane, cactus, pumpkins and melons unless you allow digging them up. Dirt or stone somebody placed looks like natural ground, so keep builds away from it. A build that reaches into a farm or an area of the Zones plugin doesn't start, and stops when such an area is drawn over it.

**Busy bots.** A bot with a job that can wait (fishing, gathering, farming, mob farm, animal farming, XP farm) can be ticked too. Its job waits while it builds and goes on afterwards.

**Materials.** From the storage network, or the chests on Your chests. Before the first start the page shows what the build uses. What is missing is asked of Crafting and the Controller. Raw materials are mined by the builders themselves, several at a time. Books are only made into bookshelves, lecterns and enchanting tables when you allow it. What nothing can supply is listed as "only you can bring".

**From the world.** Two corners: copy something that stands, to build it elsewhere, or light an existing place (torches only, no digging, no helper blocks).

## Code
`rooms.js` ready-made rooms · `planner.js` rooms into one base · `spawn.js` light and spawning rules · `files.js` schematics · `world.js` reading the world · `project.js` one build shared by its bots · `runner.js` one bot · `place.js` how to place each kind of block · `supplies.js` materials · `zones.js` areas to stay out of · `lending.js` jobs that wait while their bot builds · `store.js` saved settings, plans and helper blocks.

Tests: `npm test`. `test/build.test.js` runs real bots against a small server that follows the game's placement rules.
