# Combat & safety (TorikBot plugin)

Utility → Combat & safety. What each bot does about mobs, players and danger. Every option is
per bot and is saved under the settings key `combat_bots`.

A bot that gathers (its own job or a request) or works on a build starts with other values: NoFall, Kill Aura, Auto
Armor and Auto Totem on, only hostile mobs and what attacks it, and all of that but NoFall paused near home
(`GATHERING` in `src/fields.js`). What someone chose for the bot always wins: a saved entry lists
the chosen options under `chosen`, and one from before 2.1.0 counts as chosen as a whole. The
page then offers "Use the settings for gathering bots". When it stops, the bot is back
to its usual options.

NoFall is a cheat to an anticheat plugin, which can kick or ban for it. The page says so, and it
starts switched off for bots with other jobs.

| Feature | In short | At first |
|---|---|---|
| Save itself | Swims up before the air runs out, gets its head out of a block, leaves fire and lava, and gets off magma (sneaking, as that doesn't hurt), also on a sea floor. Still being hurt after a few seconds, it sends a command too. Still burning, it goes to water close by or pours a water bucket it carries and takes the water back up (not near a base, not in the Nether). Its job waits meanwhile. Away from home it also leaves when a mob brings it below the "Run away below health" (10), and it goes on with its trip once it has healed. A mob that looks like a player (a made-up name or id) counts as such a mob once it hits; real players don't. Without a command that works it runs, never off an edge. When it withers, an enderman or such a mob hits it, or it loses health so fast that it would soon be dead, it leaves with the run-away command, heals, and goes home. Under water it swims to the nearest air it can reach, tries another way when one doesn't work, then goes back the way it came. With a roof over the water it digs through, standing on a block it places if it has one, and sends /home, /spawn or the run-away command when that would take longer than its air lasts. The log says how each rescue ended. It digs only when there is no other way, and never near a base: there it uses /home, /spawn or the run-away command. | on |
| Defend itself | A mob that attacks is hit back with a weapon, also when Kill Aura is off. Without one, or at 8 health or less, the bot runs. Not near home. | on |
| Kill Aura | Hits mobs in reach as fast as the weapon recharges, with the best weapon it carries. Defend also walks up to hostile mobs. | off |
| Player escape | Runs a command when a player who isn't trusted comes close. | off |
| Auto Totem, Auto Armor | Keeps a totem in the off hand; wears the best armor it carries. | off |
| NoFall, Flight | No fall damage (packet or water bucket); hover and fly in a straight line. | off |
| Hide when traced | Waits at spawn after a chat text you set (such as a "someone is following you" warning), never using /home meanwhile. | on, once a chat text is set (for one bot is enough) |
| Run away at home | Near home a bot leaves when it is hurt or a listed mob comes for it, heals, and comes back. Bots share where they see listed mobs. | on |
| After a death | Goes home, picks up its items, uses a finished kit (Kits plugin) or gear from storage. | on |
| Safe at home | Pauses Kill Aura, Defend, Player escape and Flight near home. NoFall stays on there, without the water bucket. | on |

A level or health that the server writes over a hostile mob ("Lv 6 Zombie", "Zombie 18/20") is not a name
tag. A sweep never reaches calm endermen, piglins, wolves or bees while neutral mobs are switched off.
Bots that gather or build never hit endermen, whatever is set here; only a mob farm job does, and a bodyguard when one attacks.

Kill Aura never hits villagers, golems, allays, happy ghasts, tamed or saddled animals, the
program's own bots, trusted players, an endermite with a name tag (it draws endermen into a grinder), or a mob with a name on the "never hit" list. When one of
those stands next to the target, a sword is swung before it is fully charged, so the blow
doesn't sweep.

## For other plugins

`globalThis.TorikBotShared.combat`:

- `isFighting(id)`, `isEscaping(id)`, `isFlying(id)`, `isNearHome(id)`, `isHiding(id)`,
  `isRescuing(id)`, `isResting(id)` (in the safe zone at home), `isFleeing(id)`, `isRegearing(id)`, `regearOn(id)`: true or false.
  `noFall(id)`: how NoFall looks after this bot's falls right now (`"packet"`, `"bucket"`, `"both"`), or null; the core's own catching of falls keeps out then.
- `knowsWings` (2.2.18): true. NoFall and Kill Aura leave a bot alone while it glides with an elytra; the core doesn't glide with NoFall on without it.
- `setOverride(id, owner, options)` and `clearOverride(id, owner)`: force options for a while,
  also near home. With several owners, the one that came last decides. Besides Kill Aura's own
  options: `auraOnly` (only these mob ids, never players), `auraNoSweep`, `auraYRange` (blocks
  above or below the bot), `auraWeapon: "sword"`.
- For a guard (2.2.19, `guards` is true): `auraWard: () => ({ position, radius })` is what the bot looks after
  instead of itself. Defend then goes for what is near the ward, nearest first, creepers included, and up to 20
  blocks for what hurt it. `null` while there is nothing to look after: then it looks after itself.
  `auraPlayers: "attackers"` hits only players who hurt the bot or its ward in the last 30 seconds, and
  `auraFriends` (names in lower case) are never hit. Check `guards` before you switch players on: an
  older Combat ignores both and would hit everybody. `markAttacker(entity)` says that this one hurt the ward.
- `gatheringNotes(id)`: sentences for the Gathering page about what the bot has while it gathers.
- `stats(id)`, `forced(id)`, `hiding(id)`: what the page shows.
- `nameOf(bot, entity)`: the plain text of a name tag.
- `holdFor(id, fn)` (2.2.12): the bot's jobs wait while `fn` runs, and go on where they were. For Auto eat, with a
  bot that starves in the middle of a job. `null` when the bot is held already: running away and the like goes first.
- `takeFinishedSword(id, { better, walk, say, check })`: one loose sword out of the finished
  kits chest, when `better({ sharp, xp, tier })` says yes.

While the bot saves itself, hides, runs away, gets its gear or starves, `bot.torikHold` is a promise that ends when its
jobs may go on. Its other calls wait meanwhile: walks, digs, chests, teleports. A plugin's
ongoing job (`TorikBotShared.jobs`, with `pause` and `resume`) is paused and gets
`resume(id, { back })`, where `back` is the Vec3 where the bot was, if known.

## Routes (under /api)

`GET /combat` · `PUT /combat/:id/config` · `POST /combat/:id/gathering-options` · `POST /combat/:id/home-here` ·
`POST /combat/:id/gear-up` · `POST /combat/:id/fly` · `GET /combat/:id/armor`

## How it keeps the load low

A bot with nothing switched on has no work on the game tick, and saving itself costs a look at two blocks four times a second. Otherwise each feature says when it
wants its next turn. All of a bot's creatures are looked through at most twice a second, and
only the close ones are kept in between. What a mob is, its name and its owner are read once and
again when the server sends something new. Options are worked out again only when they, the home
zone or an override change. Movement packets are touched only while NoFall is on.

## Files

`index.js` page, routes and shared functions · `src/guard.js` one bot's connection and its tick ·
`src/hold.js` making jobs wait · `src/jobs.js` pausing them · `src/aura.js`, `escape.js`,
`rescue.js`, `wearing.js`, `falls.js`, `flight.js`, `hide.js`, `flee.js`, `gear.js` + `kitbox.js` one feature
each · `src/fields.js` all options with their limits · `src/saved.js` what is stored.

Tests: `npm test`, with core next to `plugins/` or `TORIKBOT_CORE` set. They run on a pretend
server with its own clock (`test/rig.js`), and saving itself on a real Mineflayer bot (`test/alive.js`, needs the Gathering plugin next to this one). All names and coordinates in them are made up.
