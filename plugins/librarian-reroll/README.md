# Librarian reroll

Fills a villager hall with enchanted book trades: every librarian ends up selling its own wanted book, and the trade is locked.

- **How.** The bot takes a librarian's lectern away and puts it back. The villager loses its job and comes back with new trades. That goes on until it sells a wanted book that no other spot in the hall has, at the wanted level and price. Then the bot trades with it once, so it keeps that trade forever, and goes on to the next.
- **Which books.** Every enchantment the server says its librarians sell, also custom ones, once each. Single books can be left out or get their own level. The price can be good (the cheaper half of what the book can cost), anything, or up to a set number.
- **Never touched.** Villagers somebody has traded with, their lecterns, other professions, nitwits and babies. A book such a villager already sells counts as found.
- **The hall.** Halls made by Base building are found by themselves. For another hall, bring a bot into it and press "The hall is here". Each villager needs its own closed cell with room for one lectern in front of it, and a place to stand before that. A closed trapdoor in the upper half of the block above the lectern keeps the villager in while the lectern is away. The bot closes an open one. If a villager gets out, cells with a way out are left alone until somebody presses "Try again".
- **Villagers can come later.** New ones are noticed while a bot is in the hall. When every villager there is done, it waits for more until every wanted book is found.
- **Starting by itself.** In a hall of Base building with villagers in it, a free bot that is there starts, or one of the builders. More join when many villagers wait, four at most. A hall where somebody pressed Stop gets no bot by itself.
- **Supplies.** One lectern for each villager without one, an axe if possible, and something to trade: 24 paper, or emeralds and what the villager asks for. They come from the hall's chests, a chest named "Librarian supplies" near it, and storage or Your chests within 128 blocks. A hall only uses the storage of its own base: the storage its bots belong to, or the main one when that is in the same world. Paper and lecterns are made on the spot from sugar cane, wood and leather when Base building is installed, or asked for from Crafting. With nothing to trade, a found villager is kept as it is and locked later. Paper sold to locked librarians earns the emeralds that are needed.
- **Several bots** share a hall and never work on neighbouring cells that could take each other's lectern.
- It carries on after a restart, also when the lectern was away at that moment.

For other plugins: `TorikBotShared.librarianReroll` has `start(botId, { build })` (returns null or why not), `stop(botId)`, `halls()`, `lacking(hallId)` and `working(position)`, which says whether a villager is still being rerolled (Librarian asks this before it trades).

Files: `src/hall.js` (one hall, shared by its bots), `src/place.js` (what a villager's cell is), `src/targets.js` (books, levels and prices), `src/work.js` (swapping, locking), `src/supplies.js`, `src/reach.js` (which storage a hall may use), `src/runner.js` (one bot), `src/store.js` (settings).

Tests: `npm test` here. `test/hall.test.js` uses Base building's small test server with a real bot; run it in parts with `--test-name-pattern`, it takes minutes in one go.
