# Pay out (TorikBot plugin)

Checks each bot's balance and pays it to one player you choose.

1. On the **Pay out** page, set **Pay to** and save.
2. **Check balances**: each bot in game runs `/bal`, and the page shows what it has and what it would pay.
3. **Pay all** (or **Pay** on one bot): you confirm the amounts, then each bot checks its balance again, runs `/pay <player> <amount>` (never more than you confirmed), and runs `/bal` once more to make sure the money left. A payment that didn't go through is flagged in the bot's console with what the server said.

Settings: the balance and pay commands, the balance message templates (`{amount}` marks the number), how much each bot keeps, a minimum, whole numbers only (on by default), and an optional automatic pay out every N hours.

Amounts like `$1,234.56`, `1.2k` and `3M` are understood. A shortened amount like `1.2k` is paid as 1200, so a little may stay behind. Only server messages are read; player chat is ignored, so nobody can fake a balance. If the balance reply isn't recognised, the console shows what the server said, so the template can be fixed.

Tests: `npm test` (Node 22+).
