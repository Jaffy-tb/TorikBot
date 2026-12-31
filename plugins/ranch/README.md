# Animal farming (ranch)

A bot looks after the animals in a pen: it breeds them, keeps a breeding stock, kills only the grown extras and takes the products to storage. Works for cows, mooshrooms, sheep, pigs, chickens, rabbits, striders and more. Page: Jobs, Animal farming.

- **Pen**: two opposite corners. Set a fence gate only if it has one; without a gate the bot drops or walks in.
- **Pit pens**: a fence post or wall with a carpet on top is a way out. This plugin teaches that to every bot (`src/posts.js` wraps `pathfinder.setMovements`). Mobs can't use it.
- **Most animals per chunk** (default 8): it never breeds past it. Every animal in the chunk counts: babies, other kinds and animals outside the pen.
- **Stock targets**: once all targets of an animal are met it stops killing it. Food requests (the page, `TorikBotShared.ranch.requestFood(count, { from })`, or Food chests that storage can't fill) still count after that.
- **Feed the young** (per animal, off by default): each feeding takes a tenth off the time they still need to grow. Breeding comes first, storage keeps "Feed the young only while storage has more of that feed than" (500), and carrots, potatoes and beetroots are not used while food is short. Only for animals the bot can breed.
- **Sword**: only swords with Fire Aspect, the highest Looting first, from storage or the finished kits chest. Without one it kills nothing and says so.
- Never touched: babies, animals named in "Never touch", tamed horses, other mobs.
- Before dark, or when a hostile mob is at the pen, it drops off what it has and waits at /home.

Needs Drop inventory 1.6.2+, storage and combat. Tests: `node --test test/*.test.js`.
