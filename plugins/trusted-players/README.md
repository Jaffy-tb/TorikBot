# Trusted players (TorikBot plugin)

- **Trusted players page** (left menu): add or remove players by Minecraft username.
- **TPA**: when any bot gets a teleport request from a trusted player, it sends the accept command (default `/tpaccept {player}`). Requests from anyone else are ignored, or denied if you turn that on.
- **Render-distance alerts**: when an untrusted player comes into a bot's render distance, a highlighted line appears in that bot's Bot Control console (and the Activity Log). Trusted players come and go silently. The same player alerts again only after the cooldown (default 120 s).

Settings on the page: the server's TPA request message(s) with `{player}` where the name goes, the accept and deny commands, the alert switch and cooldown.

Only server messages count as requests. Text typed by players in public chat is ignored, so nobody can fake a request.

On a cracked server, trust is by name, so it is only as safe as the server's login plugin that stops others from joining under a trusted player's name.

Tests: `npm test` (Node 22+).
