# Mob farm (TorikBot plugin)

A bot stands at an AFK spot (a mob grinder) and Combat's Kill Aura kills whatever comes in range, for XP and drops.

- **AFK spot**: stand the bot there and press "AFK spot is where the bot is now". It walks back when it drifts. When it is far away (after a home trip, a death or a Combat escape) it runs the **return command** (e.g. `/home farm`), standing still for the warm-up, then walks the last bit. It never digs or places blocks on the way.
- **Kill Aura**: forced on at the spot through `TorikBotShared.combat.setOverride` (Combat 1.4.0+), also inside Combat's Safe-at-home distance, with Defend chases off so it never leaves the spot. Which mobs, range and weapon switching come from the Combat & safety page. Auto Eat, Auto Totem and Auto Armor there work as usual.
- **When full** (empty slots <= setting): run the sell command (default `/sell all`, a sell GUI that opens is closed), then:
  - `sell`: get rid of what didn't sell at the spot: thrown north/south/east/west (aimed a little up, lands 2-4 blocks off) or at a block (lava, void, cactus), or shift-clicked into a hopper/chest/dropper within reach.
  - `sellHome`: dump what didn't sell at home.
  - `home`: no selling, dump everything at home.
- **Home dumps** use Drop inventory's home trip (`TorikBotShared.homeDump.run`): the "dumpchest" only, tools/weapons/armour/food/keep list stay, /home with the stand-still and /rtp retry rules. Then it goes back to the spot.
- **Job**: registers `TorikBotShared.jobs.mobfarm`, so Drop inventory 1.5.0+ shows "Mob farm" as the bot's job, and its "Send home & dump" and "Dump all bots" make the runner do the trip and come back. Role `mobfarm` on bot cards.
- Settings keys: `mobfarm_jobs` (per bot), `mobfarm_running`.
- 1.2.1: getting back to the AFK spot moved to core's shared spot keeper (core rc.43), shared with the XP farm. Needs core rc.43+.
