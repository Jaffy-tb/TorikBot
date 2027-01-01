# Shop

Works a server's `/shop` menu. The bot reads titles, item texts and buttons, never fixed slots, so it copes with menus that are laid out differently. It remembers what is sold and bought and at what price (in the database, per server), and corrects that by what a purchase or sale really cost. A menu it doesn't understand is closed and left alone.

It buys and sells only when another plugin asks, and those only do so where the user switched it on. While reading, nothing with a price is ever clicked, nor buttons such as "Sell all" or "Crates".

## For other plugins

`globalThis.TorikBotShared.shop` (missing when this plugin is off):

| Call | What it does |
| --- | --- |
| `price(item)` | From memory, at once: `{ sells: true/false/null (not read yet), buyEach, lot, most, sellEach, stock, at }`. `lot`: the least the shop sells at once, as far as it knows. `most`: the most pieces the next click could bring. Many menus name a price and a button, but not how many pieces a click buys; then that is a full stack, until a purchase of that item has shown it. `step`: the most one click buys, as far as it knows. |
| `cannotSell()` | `null`, or why this TorikBot can't sell. Selling needs core rc.126 or newer; on an older one `sell` refuses with `not-bought` and says so, and no price has a `sellEach`. Reading and buying work without it. |
| `items("buy" or "sell")` | All item names it sells or buys. |
| `look(bot, { check, say, force })` | Reads the menu when that is due. `{ ok, code, why, goods, partial }`. `partial`: a reading was cut off; what it had counts already, `price` says `sells: null` for what hasn't come up, and the next call goes on from there. Code `no-shop`, `place` (the command teleports, so send the bot home) or `later`. |
| `balance(bot)` | The bot's money, or `null`. |
| `buy(bot, item, count, { maxCost, mostCost, purpose, check, say })` | `{ got, spent, code, why }`: what really arrived and was really paid. `maxCost`: what it should cost at most. `mostCost`: what it may cost if a click brings more than the menu lets expect; the same as `maxCost` when left out. A click whose worst case costs more isn't made (`over-cost`), and what the page says goes into the log. `too-many`: more came than was wanted. Where a page asks how many, the exact amount is set there and bought at once; each press has to show on the page, and the server has to have done everything sent before, however long that takes, before the next click goes out. |
| `settle(bot, { check, say })` | After `unknown`: finds out by the bag and the balance what became of that purchase, waiting up to five minutes while another plugin has the bot. `{ item, got, spent, code, why }`, code null: it went through (and is counted), `nothing`: it didn't, `unclear`: paid, but the goods aren't there, `unknown`: still no way to tell. |
| `stopped(bot)`, `allowBuying(bot)` | After a purchase that wasn't as expected (more than was wanted, dearer than shown, or paid and nothing came) that bot buys nothing more, also after a restart, until somebody presses "Allow buying again" on the Shop page (`POST /api/shop/:bot/allow`). `buy` then answers `stopped`. `stopped` gives the reason or null. |
| `sell(bot, item, count, { purpose, check, say })` | `{ sold, earned, code, why }`. Plain items only, never tools or armor, never more than `count`. |
| `spentToday(purpose)`, `ledger(purpose)` | What was spent and earned for a purpose. `ledger().items` has it by item: `{ item: { count, spent } }`, null before the first purchase with Shop 1.0.12. |
| `busy(bot)` | A menu is open or something isn't settled yet. |

Codes for `buy`: `not-sold`, `no-money`, `over-cost`, `price-changed`, `full`, `refused`, `no-shop`, `place`, `later` (not read to the end yet, or the server wants a pause), `unclear` (paid, or no way to tell, and nothing arrived: blocked for that bot for 30 minutes). For `sell`: `not-bought`, `no-answer`, `none`, `hand-changed`. `check()` may throw to stop. The bot has to stand still. `purpose` is a name such as `crafting`, for the sums; without it nothing is bought.

A purchase that went through is always answered as one, with amount and price, also when another plugin takes the bot right after the click. `buy` throws only when nothing was bought, or when the caller's own `check()` threw; that error then carries `purchase: { got, spent, code }`. `unknown`: the bot was cut off right after a click and nobody can tell yet. Don't buy again then, call `settle` first. Such a click is written down before it goes out, so after a restart, or when the bot's thread ended, the next `buy` finds out first as well. If the goods of the same item turn up, it buys nothing and answers `settled`, with what came in `late: { item, got, spent }`: count again what is still missing.

Safety: the first purchase of something is the smallest there is, and is compared with the balance before more is bought. After a click without an answer the bot first finds out what became of it. Items with a name or enchantment of their own, and prices in another currency than the server's money, are left alone.

## By hand

`GET /api/shop/:bot/raw` shows everything the open window holds and clicks nothing. `POST /api/shop/:bot/buy` with `{ item, count, maxCost }` buys something once; the first purchase of an item is a single click, and what the server made of it comes back. A window it didn't expect is closed and described in the log.

## Tests

`npm test` plays against made-up shops (`test/support/shop.js`) in the small test world of Base building.
