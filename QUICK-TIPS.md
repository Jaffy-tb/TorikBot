<!-- Made by packaging/store/quick-tips.js. Change packaging/store/tips.json or plugins.json instead. -->

# Quick tips

What each TorikBot plugin does and how to use it, and some handy things that are easy to miss. Words in "quotes" are what you see in TorikBot.

- [Good to know](#good-to-know)
- Storage: [Storage](#storage), [Drop inventory](#drop-inventory), [Stash holder](#stash-holder)
- Making things: [Crafting](#crafting), [Smelting](#smelting), [Auto brewing](#auto-brewing), [Auto anvil](#auto-anvil), [Kits](#kits), [Base building](#base-building)
- Collecting: [Gathering](#gathering), [Tree harvester](#tree-harvester), [Farming](#farming), [Animal farming](#animal-farming), [Fishing](#fishing), [Mob farm](#mob-farm), [XP farm](#xp-farm)
- Trading: [Emerald trading](#emerald-trading), [Librarian trading](#librarian-trading), [Librarian reroll](#librarian-reroll), [Shop](#shop), [Payout](#payout)
- Staying alive: [Combat & safety](#combat--safety), [Auto eat](#auto-eat), [Trusted players](#trusted-players)
- Control: [Zones](#zones), [Controller](#controller), [Ride and sit](#ride-and-sit)

## Good to know

- **What can get a bot banned.** Check your server's rules first: many don't allow bots. NoFall, Kill Aura, flying and X-ray mining are the riskiest where an anticheat runs. NoFall and Kill Aura start by themselves for bots that gather, so switch them off in "Combat & safety" if your server forbids them.
- **Let friends teleport to your bots.** Add their names under "Utility → Trusted players". Your bots accept their teleport requests by themselves and stay quiet when they come near. Anyone else who comes close shows up as an alert. Only add people you really trust: they can also make a bot hand over what it carries.
- **Collect the money from all your bots.** Enter your name in "Pay to (Minecraft username)" under "Utility → Pay out", press "Check balances", then "Pay all". You see the amounts before anything is paid. It can also pay you every few hours.
- **Whisper a bot to empty its pockets.** Send a bot `/msg BotName !drop` in the game. If you are a trusted player, it walks over and drops its things at your feet.
- **Ask for an item from any page.** Press Ctrl K, type the item, press Enter and say how many. The storage bot brings it to a chest with the "Bring-To" role.
- **Name a chest and it knows its job.** Rename a chest in an anvil before you place it: Drop-Off, Bring-To, Food, Trash or Ignore. The storage bot reads the name when it scans. It never touches what is in an Ignore chest.
- **You rarely have to type coordinates.** Walk a bot to the place and use the button beside the field, such as "AFK spot is where the bot is now" or "Anvil is the block the bot looks at".
- **One bot, several jobs.** Set a bot to "Auto" under "Utility → Controller". It can then stop fishing to craft an order, and go back to fishing afterwards.
- **Hide when someone tracks your bot.** Does your server say in chat when somebody is tracking you? Enter that text under "Hide when traced (tracking protection)" in Combat & safety. The bot then waits at spawn and stays away from home until it's over. It does nothing until you enter the text.
- **Bots that log in and out by themselves.** Set the times under "Log in / log out times" in "Settings → General".
- **Let bots glide and fly.** Under "Flying" in "Settings → General", tick "Glide on long trips": bots glide ways over 200 blocks, with an elytra and rockets they take out of storage. Where flying itself is allowed, "Only to save themselves" gets bots out of the void and lava. Some servers ban for that. Both start off.
- **Something isn't working?** Open "Errors", pick the bot or plugin and press "Copy shown". That is just what is needed to help you. Check it for names and coordinates before you post it in public. TorikBot also reports errors to its website, with your server's address. Switch that off there.

## Storage

Sorts everything you own into labelled chests, finds it again and delivers it. One bot keeps an index of your chests, sorts what lands in the drop-off chest and brings you what you ask for on the Storage page.

1. On "Manage bots", press "Make storage bot" on the bot that will do the sorting.
2. Stand it in the middle of your base. In its "Chest Manager", set the search radius and press "Discover & Scan Base".
3. Give one chest the "Drop-Off" role (what lands there gets sorted) and one the "Bring-To" role (what you ask for arrives there).
4. Press "Sort storage chests" on its "Organize" page. Ask for things on the "Storage" page or with "Request items".

- Tip: A big base? Tick "Help with storage" on other bots and they share the work.
- Tip: On the storage bot's "Trash & compacting" page you say how much of an item to keep. The rest goes in the trash or is sold. "Pack big piles into shulker boxes" saves even more room.

## Drop inventory

Bots go home and empty their bags into a chest, or next to a player you trust. Other plugins use it to bring home what their bots collect.

1. Open Utility → Drop inventory.
2. Name a chest `dumpchest` and place it near the spot `/home` leads to.
3. Check "Home command" on the page and press "Save".
4. Press "Drop inventory" on a bot, or "Dump all bots". With "Auto dump" on, fishing and gathering bots go home by themselves when they are full.

- Tip: Do you use Storage too? Give your `dumpchest` the "Drop-Off" role in "Chest Manager", and everything the bots bring home gets sorted.
- Tip: Without Storage, choose the chests on "Your chests" instead. The name doesn't matter then.
- Tip: Is there something a bot should always keep? Add it to "Never drop these items". A star stands for anything: `*_pickaxe` keeps every pickaxe.
- Tip: "Dump all bots" sends them home one after the other. Each one unloads, keeps the tools for its job and goes back to work.

## Stash holder

A bot waits in each of your stashes, knows what is in the chests and gets it for you. It is only in the game for the trip you ask for, and can check whether somebody found the place.

1. Open Stashes and press "New stash". Pick a bot, name the stash and press "Log the bot on".
2. Stand in your stash and teleport the bot to you, or press "Ask to teleport to me". It reads every chest, shulker boxes too, and logs off right there.
3. Search for an item, click it, say how many and press "Get it". The bot logs on and takes it out.
4. Teleport to the bot and it hands everything over, or pick an output chest under "Edit" and nobody has to be there.
5. Press "Check stashes" now and then: the bots log on one by one, update their lists and tell you what changed.

- Tip: Tick "Connect it to the storage network" and the stash also shows on the "Storage" page.
- Tip: Give the stash a command like /home to come back with. Then its bot can also bring things to you or to your storage.
- Tip: The bot logs off when a player comes near who isn't on your list. Your friends go under Trusted players.

## Crafting

Crafts what you order at a crafting table, and can keep items in stock. Place an order, or set rules such as "always keep 64 torches".

1. Open Jobs → Crafting.
2. Choose a "Crafting bot" in the settings and make sure there is a crafting table near it. Press "Save settings".
3. Enter an item and "How many", and press "Check what it needs" to see if you have everything.
4. Press "Add to queue". Planks, sticks and other steps in between are made too.

- Tip: You can order a whole list at once, one item on each line, like `chest 16`.
- Tip: Under "Auto-crafting rules", choose an item and an amount and press "Add keep-in-stock rule". Smelting has the same with "Add keep-stock rule", and Auto brewing can keep a chest full of a potion.
- Tip: It can buy what no bot can get, and sells just enough of one item to pay for it. That is off until you tick "Buy what no bot can gather, smelt or craft from the server's shop" in its settings. Set the daily limit first. It needs Shop and Controller.

## Smelting

Runs your furnaces: always smelt an item, keep a stock level, or do one order. The bot loads the furnaces with input and fuel and collects the results.

1. Open Jobs → Smelting.
2. Pick the "Smelting bot" and bring it near your furnaces.
3. Press "Find furnaces".
4. Tick the fuels it may use and press "Save settings".
5. Add a rule: "Add order" for one time, "Add keep-stock rule" to always have some, or "Add always-smelt rule" for everything that comes in.

- Tip: Blast furnaces and smokers count too. They are twice as fast, so the bot fills them first.

## Auto brewing

Fills bottles and brews the potions you order in your brewing stands. It knows the right order of the ingredients and adds the blaze powder.

1. Open Jobs → Auto brewing.
2. Pick a bot, bring it to your brewing stands and press "Find stands nearby".
3. Stand it beside a still water source and press "Water is next to the bot". Press "Save".
4. Choose a potion, its strength and the bottle, and press "Add order".
5. Press "Start".

- Tip: "Keep a chest stocked" brews a potion again whenever that chest runs low.

## Auto anvil

Combines enchanted books, two at a time, up to the level you ask for. Made for servers where two books of one level make a book of the next.

1. Open Jobs → Auto anvil.
2. Pick a bot, let it look at your anvil and press "Anvil is the block the bot looks at". Press "Save".
3. Enter the enchantment, the level and "How many", and press "Add order".
4. Press "Start".

- Tip: Set up XP farm for the same bot. It then collects just the levels each step costs.

## Kits

Builds enchanted gear sets and packs them into shulker boxes. Choose the gear and the enchantments, and the bot puts the books on in the cheapest order.

1. Open Jobs → Kits.
2. Under "Gear presets", make a preset for each piece with the enchantments you want, and press "Save preset".
3. Make a kit out of your presets with "Add gear", add food or totems with "Add extra", and press "Save kit".
4. In the settings, choose the bot, its anvil and a free block as "Packing spot", and press "Save settings".
5. Pick the kit, press "Order" and then "Start". The kit comes packed in a shulker box.

- Tip: Other bots can help with a big order. Tick them in the settings.
- Tip: When no bot can get a book or an extra for an hour, the kit is made without it, and "Missing right now" says what is missing and why. Tick "Must have" in a preset for everything a kit should wait for.

## Base building

Bots build a base together from ready-made rooms or your own schematics. They light it so no mobs spawn inside, and any number of bots can work on one build.

1. Open Jobs → Base building.
2. Press "New base" and add rooms, or press "Add a schematic" for a `.litematic`, `.schem` or `.nbt` file.
3. Stand a bot where the doorway should be and press "Use where that bot stands". Press "Save".
4. Look at the plan, tick one or more bots and press "Start ticked bots".
5. Read what the build will use, then press "Start now".
6. For an Enderman grinder in the End, see "The enderman farm" on the build: bots throw ender pearls until an endermite appears, name it and set it over the hole, so endermen come running. They replace it when it is gone.

- Tip: You can tick more bots at any time, and they share the work. "What the bots are doing" on the same page shows each bot's task and why it stopped its last one, and "What they couldn't get themselves" what is still missing, why, and what they bought.
- Tip: Bots on a build can buy what is missing in the server's /shop, or gather something to sell first. That is off until you tick "These bots may use the server's /shop.", and it needs Shop. With "But only what they can't get themselves" ticked too, they gather everything they can.
- Tip: A new base is stacked on floors around its storage room, up from the spot you choose. "Floors", "Chunks around the storage room" and "Which way it grows" on the build change that. Set floors to 0 for one long base on a single level.
- Tip: Keep designs under "Saved designs"; nothing there gets built until you press "Plan it". "Add every room there is" brings pumpkin, melon and cactus farms only when one of your bots trades what they grow; you can always add one yourself.

## Gathering

Sends bots out to mine and collect what you list, and brings the haul home. Set the items and amounts you want. The bots look for them, dig, and come home when their bags are full. Any number of bots can also dig out a whole box between two corners.

1. Open Jobs → Gathering.
2. Pick a bot and list what you want, like `diamond, iron, oak`.
3. Choose the "Work place": where the bot stands, a set location, or a random teleport.
4. Check how it gets home and set a "Mining style" your server allows.
5. Press "Start gathering".
6. To empty a whole area, press "New box" under "Dig out a box", give two corners, tick any number of bots and press "Start digging".

- **Careful:** with Combat & safety installed, NoFall and Kill Aura are on for bots that gather. Switch them off there if your server has an anticheat.
- Tip: Quartz, glowstone, soul sand and other things that only the Nether has work too. The bot teleports away from your base, uses a lit portal if there is one nearby, or else builds its own and comes home the usual way. To keep a bot out of there, untick "Go to the Nether for what is only found there".
- Tip: Keep 10 obsidian and a flint and steel in storage and these trips go much faster. Without obsidian the bot needs a diamond pickaxe to get some first.
- Tip: Bots only bring home what you listed. Untick "Bring home only what the job or a request asks for" if you want their other finds too.

## Tree harvester

Cuts whole trees, forest after forest, and brings the wood home or sells it. It leaves buildings alone.

1. Open Jobs → Tree harvester.
2. Tick the kinds of trees, or none for every kind.
3. Choose "Bring it home" or "Sell it" for a full inventory, and press "Save settings".
4. Bring a bot to a forest and press "Start".

- Tip: Only need a set amount of wood? Gathering is the better choice for that.

## Farming

Harvests ripe crops between two corners and plants them again. It can keep a stock level of each crop.

1. Open Jobs → Farming.
2. Press "New farm". Stand a bot in one corner and press "Set corner 1 where the bot stands", then do the same for corner 2.
3. Tick the crops and choose where they go. Press "Save farm".
4. Press "Start farming here" on one or more bots.

- Tip: Set a "Stock target" and the bot stops harvesting that crop once you have enough.
- Tip: A crew that builds its own base looks after the crop farm in it by itself. You don't have to set that one up.

## Animal farming

Breeds animals in a pen and collects meat, leather, wool and eggs. It always leaves enough animals to go on breeding.

1. Open Jobs → Animal farming.
2. Put at least two of each animal in a fenced pen with a gate.
3. Press "New pen", set both corners inside the fence and press "Use the gate next to the bot".
4. Tick the animals and how many to keep, and press "Save pen".
5. Press "Start here" on a bot.

- Tip: Give a pet a name tag and enter its name in "Never touch animals named".
- Tip: Plenty of feed in storage? Tick "Feed the young" for an animal and they grow up in about 7 minutes instead of 20.

## Fishing

Fishes by itself, or casts once where the server fishes for you. It can go to a fishing spot with a warp.

1. Open Jobs → Fishing.
2. Give the bot a fishing rod and bring it near water.
3. Press "Auto fish". If your server has an AFK fishing area, check "AFK warp command" and press "AFK fish" instead.

- Tip: "Add common fishing junk" makes the bot throw rotten flesh and the like back into the water.

## Mob farm

Stands at your mob farm, kills what comes and sells or stores the drops. When the bag is full it sells, throws away or takes home, as you choose.

1. Open Jobs → Mob farm.
2. Stand the bot at your mob farm and press "AFK spot is where the bot is now".
3. Choose what happens when it is full: sell, throw away or take home. Press "Save".
4. Press "Start mob farm".

- **Careful:** it uses Kill Aura. Check that your server allows it.
- Tip: Tools, weapons, armor and totems are never sold or thrown away.

## XP farm

Collects XP at an armadillo farm or a mob grinder. Auto anvil and Kits can ask it for the levels they need.

1. Open Jobs → XP farm.
2. Choose the type: "Mob grinder" or "Silverfish / Infestation farm" (armadillos and a dispenser).
3. Stand the bot where the XP reaches it and press "Stand spot is where the bot is now".
4. For a silverfish farm, let it look at the button and press "Button is the block the bot looks at". Press "Save".
5. Press "Start XP farm".

- **Careful:** it uses Kill Aura. Check that your server allows it.
- Tip: "Stop at XP level" ends the job once the bot has enough.

## Emerald trading

Trades your items to villagers for emeralds, on a timer. It takes the items from supply chests and puts the emeralds away.

1. Open Jobs → Emerald trading.
2. Choose the "Villager type" and the item to trade, such as wheat with farmers.
3. Stand a bot in your villager hall and press "Look around this bot". Choose the hall spot and your supply chests from what it finds.
4. Press "Save settings", then "Start job" on a bot.

- Tip: "Add a trade" lets one bot do several trades, one after the other.

## Librarian trading

Buys the enchanted books you choose from librarian villagers. It pays with emeralds and books, on a timer.

1. Open Jobs → Librarian books.
2. Press "Add a book" for each enchantment and set the most you want to pay.
3. Place a chest for each enchantment and name it after it, like Mending, or let the books go into storage.
4. Choose where emeralds and books come from, and press "Save settings".
5. Bring a bot into the hall, press "Set hall spot here" and then "Start job".

- Tip: "Look at librarians" shows what everyone sells without buying anything.

## Librarian reroll

Rerolls librarians until every villager in the hall sells its own wanted book. It locks each trade and never touches villagers you have traded with. Works in a hall you built too. It can also turn villagers into farmers and sell them your crops for emeralds, and buy the finished books for your storage.

1. Open Jobs → Librarian reroll.
2. Give every villager its own closed cell with room for a lectern in front.
3. Bring a bot into the hall and press "The hall is here".
4. Untick the books you don't need and press "Save settings".
5. Press "Start".

- Tip: The bot needs lecterns, and paper or emeralds to lock the trades. Put them in a chest near the hall.
- Tip: Put a few stacks of cobblestone in that chest too. The bot closes the cells of waiting villagers with it, so that they don't take each other's lectern.
- Tip: Want emeralds as well? Enter a number at "Farmers in a hall". The first villagers then become farmers, and the bot sells them your potatoes, carrots and pumpkins.
- Tip: Want the books in storage too? Enter a number at "Keep of each book". The bot then buys the ones you have fewest of.

## Shop

Reads the server's /shop and its prices, and buys or sells for jobs you allow to. For servers with a /shop menu. It finds its way through the menu by reading it, and never buys anything by itself.

1. Open Utility → Shop.
2. Choose a bot and press "Read the shop now". It looks through the menu and lists the prices, and buys nothing.
3. To let a crafting bot buy, open Jobs → Crafting and tick "Buy what no bot can gather, smelt or craft from the server's shop".
4. To let bots on a build buy, open the build under Jobs → Base building and tick "These bots may use the server's /shop.".

## Payout

Checks each bot's money and pays it to a player you choose. For servers with /bal and /pay.

1. Open Utility → Pay out.
2. Enter your name in "Pay to (Minecraft username)" and press "Save settings".
3. Press "Check balances" to see what every bot has.
4. Press "Pay all", or "Pay" on one bot, and confirm the amounts.

- Tip: "Keep on each bot" leaves them some money. Automatic payouts don't ask first, and one can start right after you save, so check the name and pay once by hand before you switch them on.

## Combat & safety

Fights mobs, wears armor, uses totems, breaks falls and escapes from players. It also gets a bot's gear back after a death.

1. Open Utility → Combat & safety.
2. Pick a bot at the top. Every bot has its own settings.
3. Tick what you want. "Always wear the best armor it carries" and "Keep a totem of undying in the off hand" are good ones to start with.
4. Bring the bot home, press "Home is where the bot is now" and then "Save".

- **Careful:** NoFall, Kill Aura and Flight can get a bot kicked or banned on a server with an anticheat.
- Tip: Trusted players and your own bots are never hit.
- Tip: After a death a bot goes home and gets equipped again, and if it died near home it picks up its things. That is on from the start, so make sure `/home` works for every bot.

## Auto eat

Bots eat when they are hungry and fetch more food when it runs out. You choose which foods they may eat.

1. Open Utility → Auto eat.
2. Fill a chest with food. With Storage, name it Food and scan it. Without, mark it "Food for the bots" on "Your chests".
3. Tick the foods they may eat. "Every safe food" is a quick start.
4. Press "Save auto eat settings". It is on for every bot, and you can switch it off for single ones.

- Tip: Golden apples are only eaten at low health and never fetched from chests.
- Tip: Bots cook raw meat and fish instead of eating it raw. Put a furnace or smoker near your food chest, and give the bots some coal. With Smelting, meat in storage is cooked for them.
- Tip: With Storage, "Keep the Food chests stocked" on the storage bot's "Organize" page refills the food chest by itself.

## Trusted players

Accepts teleport requests from people you trust and warns you about others nearby. Drop inventory can also hand things to a trusted player.

1. Open Utility → Trusted players.
2. Enter a friend's "Minecraft username" and press "Add".
3. Have them send a bot a teleport request. It accepts by itself.
4. Nothing happens? Copy your server's message into "TPA request messages" with `{player}` where the name goes, and press "Save settings".

- **Careful:** on a server without Microsoft login, trust goes by name only. It is as safe as the server's own login.
- Tip: Your own bots trust each other from the start.

## Zones

Makes every bot walk around your farms, so crops aren't trampled. Only bots that farm go in. It has no page of its own.

1. Set both corners of your farm under "Jobs → Farming".
2. That's all. Every other bot walks around it from then on.

## Controller

Lets one bot hold several jobs, and lets jobs ask each other for items. It has nothing to share out until you add plugins that give bots jobs.

1. Open Utility → Controller.
2. Set a bot to "Auto". "Strict" bots do one job only.
3. Give it its jobs on their own pages, such as Fishing and Crafting.
4. Tick "Gathering requests" for the bots that may fetch what another job is missing.

- Tip: Need something now? Enter it under "Requests" and press "Request".

## Ride and sit

Bots get into nearby minecarts or boats and stay seated. Useful for loading flying machines.

1. Open Utility → Ride.
2. Bring the bot near a minecart or boat.
3. Press "Sit now", or "Keep seated" to have it get back in after a death or reconnect.
4. Press "Stand up" when you are done.
