# XP farm (TorikBot plugin)

For an armadillo + Potion of Infestation XP farm. The bot stands in the kill area, presses the button that makes a dispenser splash the armadillos with Potion of Infestation, and Combat's Kill Aura kills **only the silverfish** that come out. The XP orbs fly to the bot.

- **Stand spot**: stand the bot in the kill area and press "Stand spot is where the bot is now". It walks back when it drifts (never digs or places blocks); when far away it runs the return command (e.g. `/home xp`) standing still for the warm-up. Shared code: core's `spot` keeper (core rc.43), also used by Mob farm.
- **Button**: point the bot at the button (or lever) and press "Button is the block the bot looks at". The bot clicks the button's visible face while holding something harmless and checks it turned powered (one retry). Out of reach from the stand spot: it walks over, presses and walks back. A lever is flipped on and back off.
- **When to press**: `clear` (default) = once no silverfish are left within the watch distance for `clearSeconds` (time for the XP orbs), never sooner than `pressEverySeconds`, and anyway after `maxWaitSeconds`; `timer` = every `pressEverySeconds`. After `noSpawnPresses` presses in a row with no silverfish it warns that the dispenser may be empty.
- **Killing**: Combat 1.6.0 override `{ killAura: true, auraOnly: ["silverfish"], auraNoSweep: true, auraDefend: false, auraRange }`. Only silverfish, never players (RealisticVillagers villagers are fake players), villagers or armadillos; sword hits are timed at 65% charge so they never sweep (a sweep would hit the armadillos); weapon auto-switch forced on. Cleared when it leaves the spot, dies or stops.
- **Stop at level**: optional, stops the job when the bot reaches that XP level.
- **Job**: `TorikBotShared.jobs.xpfarm` (kind ongoing, pause/resume) so one-job-per-bot, the controller, Drop inventory's Send home & dump / Dump all bots and Auto eat's food trips all see it. Role `xpfarm`.
- Pauses and clicks follow the bot speed setting (Settings → General): button clicks report click-ok / click-ignored, walking is tuned by core.
- Settings keys: `xpfarm_jobs` (per bot), `xpfarm_running`. Needs core rc.43+ and Combat 1.6.0+.
- 1.0.1: "Button is the block the bot looks at" works when the look-ray goes through the button (buttons have no hitbox in the bot's world data) and hits the block it is stuck to.
- 1.0.2: never skips the click because the button "looks pressed" (the translator can show it powered all the time); a press counts when the button turns on or a splash potion flies out near it; the bot turns its head to the button first.
- 1.0.3: snaps the head to the button and waits two ticks before clicking; every press logs distance, head angle and the button state, and the page shows "last press: …".
- 1.0.4: real cause of "never presses": the reach check passed the saved {x,y,z} to Mineflayer's blockAt, which needs a Vec3 ("pos.floored is not a function"), so every press failed before clicking. Failed presses no longer count as "no silverfish".
- 1.0.5 (the owner: it beat the silverfish with a fishing rod, wants the sword): with Combat 1.6.1 it uses the sword, hitting at 65% charge (no sweep); auto-switch forced on.
- 1.0.6 (the owner: "No path to the goal!" after moving the stand spot): reach = 5 blocks to the button's block (what the server accepts); optional "Press from" spot; walks to press with no digging or block placing; clear error when it can't.
- **Farm for another job** (1.0.7): `TorikBotShared.xpfarm.farmTo(id, level, { owner })` runs this bot's XP farm (its own settings) until it reaches `level`, then stops. Returns `{ done, stop() }`; `done` rejects when stopped or the bot leaves. `ready(id)` says what the farm still needs, or null. The Auto anvil plugin uses it to farm exactly the levels each book combine costs. The bot's own XP farm job must be paused or off meanwhile.
- 1.0.8 (the owner): never presses while a silverfish is within Kill Aura reach (reach + 0.5 from the bot), in every mode and on the first press; only "Press the button now" overrides it.
- 1.0.9 (the owner: farming for Auto anvil sat at "waiting for the next press"): closes any open window before pressing; logs every press attempt; status shows "next press in Ns" and a failed press reason instead of hiding it; the farm-for-another-job line shows presses and the last press.
- 1.0.10 (the owner: farming for Auto anvil, 14 presses, XP stays 0, dispensers full): Kill Aura is held OFF (override killAura:false) whenever the runner is not killing, instead of handing the bot back to Combat's own Kill Aura (animals on) while it walks around the farm; status counts armadillos near the farm and says when presses bring no silverfish.
- 1.1.0 (the owner): **XP farm type** per bot, picked at the top of the XP farm page: "Silverfish / Infestation farm" (everything above) or "Mob grinder" (stand at its own stand spot, Kill Aura on the mob list, or on the ticked groups hostile/neutral/animals by Combat's rules; sword sweeps optional; no button). Each type keeps its own settings (saved as { type, infestation, grinder } in xpfarm_jobs; old settings become the infestation ones). Switching type switches a running farm at once. farmTo (Auto anvil) farms with the bot's current type. Drops from grinder mobs are not handled (use the Mob farm job for selling/discarding).
- 1.1.1 (the owner: "don't kill aura them, only attack the mob in front of it"): the mob grinder no longer uses Kill Aura (held off). It faces a saved direction ("Face where the bot looks now", look {yaw,pitch}) and hits only bot.entityAtCursor(attackReach, default 3) when that mob is allowed (list or groups; never players, villagers, golems, named mobs), on the weapon cooldown (sword 650 ms, 410 ms with sweeps off). Takes a sword (else axe) from the hotbar if it holds no weapon. src/grinder.js.
- 1.1.2 (the owner): "Never attack mobs named" (protectNames, default Rex) for both types. The grinder no longer skips a mob just because it has a name (the server names them); the infestation farm passes the list to Combat (auraNeverNames). Needs Combat 1.6.2.
- 1.1.3 (the owner: "kill aura but only the mobs on the same y level"): the mob grinder is back on Kill Aura (list or groups, sweeps as set, protected names, server names ignored) limited to its own Y level, setting yTolerance (default 0). Facing/front-only hits (1.1.1) removed. Needs Combat 1.6.3.
- 1.2.0 (the owner): mob grinder drops: runs the trash command (default /trash) and shift-clicks ONLY the listed drops (default rotten_flesh; plain items only, gear refused in the list) into the trash window, once one drop reaches trashAt (default 60, close to a stack) or the inventory has trashWhenFree (1) empty slots left. Kill Aura held off while trashing. "Trash the drops now" button. src/trash.js (the shift-click loop is like mobfarm's intoContainer; not shared yet).
- 1.3.0 (the owner): drops fallback chain: /trash -> hold each listed drop and run the sell-hand command (default /sell hand; stops at the first stack the server keeps) -> home trip into the storage network (Drop inventory homeDump.run, dumpchest), then back to the spot. Both fallbacks on by default, each a checkbox.

## 1.3.1
Kill Aura rules ask Combat (1.6.4) to keep the sword (auraWeapon "sword"), for the infestation farm and the mob grinder.

## 1.3.2
shared.xpfarm.adopt(fromId, toId): a bot joining a job takes another bot's XP farm settings when it has none (kits helper bots).

## 1.3.3
farmTo waits while another bot is farming (for another job) at the same stand spot: one bot at a time per spot, so the Auto anvil's bot and kits bots never fight over the mobs and the XP. Bots with their own stand spot farm at the same time.

1.3.4: a bot waiting for another bot to finish at the same stand spot walks to the storage drop-off chest first, instead of waiting on the spot. XP orbs go to the nearest player: the kits bot waited there and took every orb while the helper farmed for 20 minutes and stayed at level 0.

## 1.4.0 (the owner, 2026-12-24)
- No sword (it died): the stored sword with the highest Sharpness; then `src/boost.js` puts the best XP Boost book storage has on it at the Auto anvil's anvil, farming on to the levels the anvil asks. Better books raise it later, up to V. With "Put Sharpness books above VIII…" on for that bot (off by default), a sword with XP Boost also gets the best Sharpness book above VIII that raises it by 3 or more (or to XV). A piece the bot is making for a kit order is left alone (kits 1.1.30).
- A bot whose sword has no XP Boost also takes a loose XP Boost sword from the finished kits chest (combat 1.9.0). Shulker boxes there are never touched.
- Stored swords are free to take while a kit order is open, except the pieces that order waits for (kits 1.1.29).
- After a death sword and armor are looked at right away instead of after 10 minutes. Off with Combat & safety's "Get new gear from storage".

## 1.5.0 (the owner, 2026-12-27; built on 1.4.3)
- Skeletons next to the zombies: Kill Aura hits them with the Hostile mobs group on, or with `zombie, skeleton` in "Only these mobs".
- "Everything the zombies and skeletons drop" (`mobDrops`, on by default): bones, arrows, iron, carrots, potatoes and the mobs' worn-out bows, iron swords/shovels and leather/gold/chain/copper/iron armor go too. `src/drops.js` keeps what is the bot's own: what it brought to the stand spot, its best sword, armor for an empty slot, kit order pieces, all diamond and netherite gear, anything named or custom.
- Order: /trash, /sell hand (an item the server won't buy no longer holds up the others), then the dumpchest. Drops nobody takes are held until 4 slots or fewer are free (or the farm turn ends and they take 3 slots or more), then only those drops go into the dumpchest; what the bot carries for another job stays. Home trip only when that fails.

## 1.5.1
When the server answers that the bot may not use the trash command (it needs a rank or perk), the bot stops asking until it reconnects and goes straight to /sell hand. Before, every try cost 6 seconds.
