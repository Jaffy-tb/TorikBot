// Villagers the Librarian reroll plugin is still rerolling: one trade would lock them on a book
// nobody chose, so they are left alone until it is done with them.
const busy = (bot, v) => { try { return !!globalThis.TorikBotShared?.librarianReroll?.working?.(v.entity.position, bot.game?.dimension); } catch { return false; } };
const free = (bot, list) => list.filter(v => !busy(bot, v));
module.exports = { busy, free };
