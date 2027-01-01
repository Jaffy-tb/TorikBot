# Stash holder

A bot waits, logged off, in each of your stashes. It knows what is in the chests, logs on when you want something and logs off again.

- **New stash.** Pick a bot and a name. It logs on, you stand in the stash and teleport it to you, it reads every chest it can reach (double and trapped chests, barrels and shulker boxes, also the boxes inside chests) and logs off where it stands.
- **Getting items.** Search all stashes at once on the Stashes page, pick an item and an amount, add more items if you like. The bot takes them out and then: you teleport to it, or it puts them into the output chest you picked. With a command that brings it back (like /home) it can also come to you, or take the items to your storage. Items that only lie in a shulker box come with the whole box.
- **Check stashes.** The bots log on one by one, read the chests again and log off. The page shows what is missing or new, which blocks around the chests were broken, placed or changed, and which unknown players were near. The mark stays until you press "I've seen it".
- **Connected or separate.** A connected stash also shows on the Storage page. A separate one only shows on the Stashes page.

What it does to stay safe:

- Teleport requests are only accepted from the player names you entered, and only while the bot waits for you. The commands need `{player}` in them for that reason.
- While a bot belongs to a stash, other plugins can't send commands with it, start it, or give it a job. "Log in all" and the program's start pass it by.
- It logs off as soon as an unknown player is near (can be switched off), when it gets hurt, or when Combat & safety runs away.
- It breaks and places nothing.
- Coordinates show in one place only, behind "Show coordinates" in a stash's details. They are taken out of logs, errors and consoles, and are never sent in the game chat.
- What it holds is written down before every move, so a lost connection or a restart loses count of nothing. If nobody comes, everything goes back into the chests.

Good to know:

- One bot holds one stash. Chests farther than the set distance (32 blocks, at most 64) aren't looked for.
- "Set that home" replaces the bot's old home of the same name.
- A server that words teleport requests differently: Settings, "Commands of your server".

Files: `src/trip.js` (one trip), `src/chests.js` (finding, reading, taking, putting), `src/guard.js` (who may do what with the bot), `src/around.js` (blocks around the chests), `src/store.js` (tables, search, settings).

Tests: `npm test` here, with real bots on the small test server in `test/support/world.js`.
