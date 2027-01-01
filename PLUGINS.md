# TorikBot plugin split

The bot is now two parts:

| Part | Folder | What it does |
| --- | --- | --- |
| Core | `core/` | One Mineflayer bot, chat and movement commands, pathfinding, the serial task queue and cancellation, the logs, the dashboard shell, and the plugin host. |
| Storage plugin | `plugins/storage/` | Chest registry, discovery and scanning, the item index, item identity and icons, transfers, drop-off and batch sorting, self-sort, sort recovery, delivery, and auto-eat (food, food policy, safe hand). |

Core runs without any plugin: you get a bot you can start, stop, chat with and move. Storage features only appear when the plugin is on.

## Plugins page (turning plugins on and off)

The dashboard's **Plugins** tab lists every plugin with an on/off switch.

- Core finds plugins by itself: every folder in `plugins/` that has an `index.js`. `PLUGIN_PATHS` adds folders that live elsewhere (comma-separated).
- Switching a plugin is saved right away, in the `plugins_disabled` entry of core's `settings` table, and **applies after a restart**. Plugins register tasks, routes and timers, so they are never unloaded while the bot is running.
- With Docker Compose, **Restart to apply** restarts the app for you. `TORIKBOT_SUPERVISED=true` in `docker-compose.yml` tells core that Docker will start it again. The button waits for the running task to finish. Without Docker, restart the app yourself.
- A plugin that is off keeps its data. Its pages, tasks, commands and automation are gone until it is turned back on. The dashboard hides anything tagged `data-plugin="<name>"` when that plugin isn't running.
- A plugin that fails to load is shown as **Failed to load** with the error, and the rest of the bot still starts.
- API: `GET /api/plugins`, `PUT /api/plugins/:name` with `{ "enabled": true|false }`, and `POST /api/system/restart`.

## Adding and removing plugins one by one

- `plugin-library/` holds one zip per plugin and an `index.json`, made by `node packaging/plugin-library.js <folder>`. The Get plugins page adds them and the Plugins page removes them with a click, without internet. Changes apply after a restart; saved data stays. Without that folder the page only has the on/off switches. `TORIKBOT_PLUGIN_LIBRARY` points somewhere else.
- A new install unpacks all of them, or none when `plugins-choice.txt` in the data folder says `none`. An install that already has plugins keeps them and gets their updates.
- A zip from the library is checked against its checksum. That shows it arrived undamaged; it is as trustworthy as the program it came with. TorikBot's own zips, from the library or the website, can also be uploaded by hand, several at once and without a dashboard password. Any other zip needs the password and asks first, because a plugin can do anything TorikBot can.
- **Get plugins** also takes new plugins and plugin updates from the website, without updating the whole program (`core/src/plugins/store.js`, `offers.js`). `TORIKBOT_PLUGIN_STORE` is the address; without it nothing is asked. The website's list is signed with the update key and holds the size and SHA-256 of every zip. New plugins are unpacked at once; an update waits in `plugins/.next-<name>.zip` for the next start, because a running plugin still reads its files.
- What the page says is in `packaging/store/plugins.json`: a group and a text per plugin, why it `needs` another, and which it `recommends`. Keep recommendations to the few that matter, each with its reason. A new plugin needs an entry there.
- `minCore` there is the oldest core a plugin runs on. Raise it, for all or for one plugin, when a plugin starts using something new in core, together with `minApp`, the TorikBot version people know it by.
- To publish: raise the version of every changed plugin, then `node packaging/store/build.js <folder> --key <private key> --words <file with words that must not be in the list> --previous <the last plugins.json>`.
- The same source gives the same zips, byte for byte, so anyone can check them.

## Working without the others

A plugin must work when the others aren't installed. It asks `globalThis.TorikBotShared` for them when it needs them, and core (`core/src/standalone/`) answers for three that are missing or off, marked `basic: true`:

| Missing | Core's stand-in |
| --- | --- |
| storage | Your chests: the owner picks chests to take from and put into. `storage.refresh(bot)` looks into the ones nobody opened lately; call it before planning. |
| inventory-drop | `homeDump`: the home command, then the nearest chest that takes items. |
| combat | `setOverride`: hits mobs in reach at a farm. |

`torikbot` in a plugin's `package.json` holds its `title`, `needs` (can't work without), `worksWith`, `chests` (`take`, `put`, `food`) and `without`: a sentence per missing plugin, shown on its page and in the library.

## More than one storage

A base that has to stay apart can have a storage of its own (`core/src/storages/`): its own chest list, item index, tasks and storage bot, next to the main storage. A Base building crew that is on its own gets one by itself, and a storage bot from its ranks once its storage room stands. Each one is a separate database file and a separate copy of the storage plugin, so neither can see the other's chests, tasks or bots. Without such a base nothing changes.

Every bot belongs to one storage: the main one, unless it is a member of another. A plugin that works for any bot asks `globalThis.TorikBotShared.storages` (it may be missing in an older core):

| Call | What it gives |
| --- | --- |
| `of(botId)` | The storage API of that bot's own storage (same calls as `TorikBotShared.storage`). `null`: the bot uses the main storage, or its own isn't ready yet. |
| `shared(botId)` | `TorikBotShared` as that bot should see it. `storage` is its own one, and what makes things out of the main storage isn't there. |
| `db(botId)` | The database with that bot's `chests` tables. |
| `idOf(botId)`, `idOfBot(bot)` | The number of its storage (`null`: the main one), and the id of a mineflayer bot. |
| `dumpOf(botId)` | Its own Drop-Off chests, used instead of the dump chest whatever they are named. |

A job that only works with the main storage calls `ctx.bots.mainStorageOnly?.(botId)` where it refuses the storage bot. Dashboard requests say which storage they mean with the header `X-Torik-Storage`; without it that is the main one (`core/public/js/storages.js` sends it).

## Several cores

The bots of a base with a storage of its own can run in a worker thread (`core/src/threads/`, setting `core_threads`, off by default, counts from the next start). Every plugin is then loaded twice: in the main program and in that thread, each with its own bots. Most plugins need nothing for this. What to know:

- `ctx.bots.list()` still names every bot. `onConnect` gives only the bots of the same thread, so work that starts from a live bot is done once.
- Work that goes through a saved list instead (builds, orders, areas) runs in both. Ask `TorikBotShared.otherThreads?.bot(id)` and `.build(id)` and skip what is `true`.
- Settings are shared: a write in one thread is read in the other at once, and two writes of one JSON list are put together by key or `id`. A plugin that keeps its settings in memory for good drops them in `ctx.db.onOtherWrite?.("its_key", () => { ... })`, or keeps them only while `ctx.db.settingsVersion` stays the same.
- Requests such as `/api/<plugin>/<botId>` and `/api/<plugin>/bots/<botId>` are answered by the thread that has the bot. In the answer to `GET /api/<plugin>`, the entries of `bots` and `builds` come from the thread that runs them.
- Plugins that only work with the main storage aren't loaded in such a thread. A plugin that looks after all bots at once can ask for the same with `"torikbot": { "mainThreadOnly": true }` in its `package.json`.
- One of those that has something to do for the bots of such a base as well leaves a part there: `tend(ctx)` next to `init(ctx)`, called in the thread instead of `init`. Farming does, for the fields of a crew: `TorikBotShared.farming` and `jobs.farming` are there too.

A second switch (`core_threads_jobs`, off by default) moves bots of the main base into a thread called "Gathering": those whose only job says `ownThread: true` in `TorikBotShared.jobs`, unless they are Auto bots, storage bots or part of another storage. The main storage, the Controller, the anvil and the kits stay in the main program. A bot that gets another job moves back by itself.

- Set `ownThread: true` only on a job that needs nothing of the main program besides what the plugins below offer, and that remembers its work in the settings.
- A plugin that stays in the main program can leave a part in that thread: `remote(ctx)` next to `init(ctx)`. It is called in the thread instead of `init` and puts there what other plugins look for in `TorikBotShared`. Storage (`shared.storage`, with `fromAfar: true`: looking things up and `reportContents`, no orders), Auto anvil (`makeOn`, `busyAtAnvil`, `combineReady`) and Kits (`claims`, `openOrders`) do.
- `ctx.threads` lets the two copies of a plugin talk: `tell(kind, data)` and `on(kind, fn)` for notices, `await ask(kind, data, ms)` and `answer(kind, fn)` for questions (`null` when no answer came in time). `several` is false when there are no threads, `inThread` says which copy this is. Only plain data gets across, no bots, items or functions.
- Whoever listens to `TorikBotLib.containers.on("closed", ...)` in the main program also hears of chests a bot in that thread closed: then `far` is true, `bot` is `null` and the items are plain copies.

## Walking

Core fixes the pathfinder for every bot (`core/src/bot/walking.js`): blocks the server refuses, steps it takes back, building straight up, edges, long ways. A plugin calls `bot.pathfinder.goto(goal)` or `setGoal(goal)` with its own `Movements` as always, and needs no fixes of its own. `goto` ends with "No path to the goal!" when there is no way with those rules. The setting `core_walking` = `off` gives the old walking back.

It also adds steps the pathfinder doesn't know (`core/src/bot/ways.js`): one step straight down, ladders and vines both ways, open doors, gates and hatches, water. Only when `goto` finds no way at all, it looks once more with shut doors, gates and hatches (opened, and shut again behind the bot; never iron ones, and no gate with an animal close by), drops of two or three blocks that it can get back from, and jumps over a gap of one block. Your `Movements` count for these steps too: `exclusionAreasStep` keeps a bot off a door as it does off any other place. Nothing is dug or placed for them. The setting `core_walking_ways` = `off` takes them out. When that finds nothing either, it looks a last time with longer jumps (`core/src/bot/leaps.js`): with a run-up over gaps of up to four blocks, round a corner, onto a ladder or vine. Each one is tried out with the bot's own physics before the walk takes it, and over a deadly drop it has to work a moment earlier or later as well. Your code sees them as steps of the kind `leap` in `bot.torikWalking.ahead()`. The setting `core_walking_leaps` = `off` takes them out.

## Flying

Where the server allows it and Settings → General says so (off from the start), core flies a bot back up from the void, lava or a deadly fall, and with Fast speed it turns longer walks into flights. A plugin does nothing for that: it calls `bot.pathfinder.goto(goal)` as always. No job may need flying: every walk has to work on foot, and within 100 blocks of its home a bot always walks. `bot.torikFlying` is true while core moves the bot through the air: leave its keys alone then. `bot.torikSaving` is true while it gets a bot out of a fall or lava, which can take a minute over nothing: start nothing with it then, no command either. Over nothing it sends `/rtp`, and `/home` once it stands somewhere, unless a job walks it first. For a place that is hard to reach on foot there is `globalThis.TorikBotShared.flight` (it may be missing in an older core):

| Call | What it does |
|---|---|
| `can(bot)` | May this bot fly right now? |
| `hover(bot, { x, y, z })` | Flies there and holds still. `{ ok, why, holding, release() }`. `release()` brings it down safely; a new walk does that too. When `ok` is false, go on foot. `holding` turns false when flying is switched off or refused: the bot then comes down by itself. |

Long trips with an elytra are something else: real gliding with rockets, as a player does it, on any server, off until somebody switches it on under Settings → General → Flying (`core/src/bot/elytra`). `hike` (`core/src/shared/hike.js`) asks before each leg of a long walk, so a plugin that walks far with it needs nothing more. The bot lands at least 32 blocks from the goal and walks the rest, and every trip has to work on foot too. A walk asked for in the air waits until the bot has landed. `bot.torikFlying` is true meanwhile. For other long ways there is `globalThis.TorikBotShared.elytra` (it may be missing in an older core):

| Call | What it does |
|---|---|
| `can(bot)` | Is it switched on for this bot, and has the bot an elytra and enough rockets? |
| `trip(bot, { x, y, z }, { interrupted })` | Glides near there, when it is 200 blocks or further (`y` may be null). True: it stands again, nearer than before. False: nothing happened, go on foot. It lands early when `interrupted()` says true. What the bot lacks it first takes out of the storage chests within 64 blocks: an elytra, 16 rockets, or paper and gunpowder to make them. Nothing is bought. |
| `supply(bot, { interrupted })` | Takes those along now, beside the chests, for a way back that starts far from them. True: it can glide. (core rc.192) |
| `keeps(id, item)` | True for the elytra and rockets of a bot that may glide: leave them in its bag. (core rc.192) |

## Performance

All bots and plugins share one processor core, so one slow plugin makes every bot late. System → Performance shows how much of that core each bot and each plugin uses, and what was running whenever everything stood still for a quarter of a second or longer. Look there after changing a plugin.

- Nothing has to be added to a plugin. What it sets up through `ctx` (tasks, page routes, `schedule`, `onConnect`) and its own timers count as that plugin's work, and so do its listeners on a bot.
- One check for many bots counts for the bot whose blocks it reads (`bot.blockAt`), whose way it searches or whose pace it asks for (`ctx.speed`). Until then it is shown as "Not for one bot".
- A job's loop needs a real pause (`ctx.speed.wait` or a timer) in every round. Awaiting something that is already there lets nobody else run.

The numbers come from `core/src/system/load`. Setting `core_load_watch` = off stops the measuring.

## Getting something done

The plugin "Progress and alerts" (`plugins/alerts`) warns when a bot gets nothing done. It judges a job by what the job says about itself, so a plugin with a job adds one function to its entry in `TorikBotShared.jobs`:

```js
shared.jobs.myjob = { label, kind, has, /* ... */
  progress: id => runner ? { n: runner.found, on: !runner.isNight, doing: runner.detail } : null };
```

| Field | What it says |
|---|---|
| `null` instead of an object | Nothing of this job runs on that bot right now |
| `n` | Results so far, any number that only grows while the job runs |
| `signs` | What counts as a result besides `n`: `"mined"`, `"collected"`, `"xp"`. With neither, a job is judged by its runs and orders only |
| `on: false` | It waits for a good reason (night, crops that grow): that time doesn't count |
| `fine: true` | All is well whatever the numbers say |
| `doing` | What it does, in words. Only for the page |
| `away: true` | It is out for what it needs: three times the minutes |
| `group: { key, name, what }` | Bots that work on one thing together; `what` is `"build"` or `"box"` |
| `runs: { at, ok, why }` | How its last run ended; `ok: null` when somebody stopped it |
| `orders: [{ id, what, made, count, status, retries, fails, why, same }]` | Its orders in turn. `what` is an item id and may go to Discord; `same` tells orders with one `what` apart and is never shown |

It is asked four times a minute: answer from memory, without looking around in the world. A job without it is never judged. A new job needs its minutes in `LIMITS` (`plugins/alerts/src/store.js`).

What a bot mines, breaks in a field and how often it dies is counted by itself. For the rest call `globalThis.TorikBotShared?.tally?.(botId, kind, itemId, n)` with `"placed"`, `"caught"`, `"made"`, `"traded"` or `"killed"`.

A job that ends because its work is done calls `globalThis.TorikBotShared?.jobDone?.(botId, name)` with its name in `jobs`. Otherwise it counts as one that stopped by itself.

## Running

```bash
npm install            # one install for core and plugins (npm workspaces)
cp env.example .env
npm start              # node core/src/server.js
npm test               # core tests, then storage plugin tests
```

Docker works as before (`docker compose up --build`).

## The rule

**A plugin never requires a core file.** Everything it uses from core arrives in `ctx` when core calls `init(ctx)`. Inside the storage plugin, `src/host/*` hands those pieces out to the rest of the code:

| Plugin file | Gives you |
| --- | --- |
| `src/host/connection.js` | `ctx.bot` |
| `src/host/cancellation.js` | `ctx.cancellation` |
| `src/host/database.js` | `ctx.db` |
| `src/host/logger.js` | `ctx.log` |
| `src/host/navigation.js` | `ctx.navigation` |
| `src/host/pathfinder.js` | `{ goals: ctx.bot.goals }` |
| `src/host/tasks.js` | `ctx.tasks` |

So `src/host/` is the whole interface. If the plugin ever needs something new from core, add it to `ctx` in `core/src/plugins/host.js`, expose it in a new `host/` file, and raise the API version if the change breaks existing plugins.

## Plugin shape

```js
// plugins/<name>/index.js
module.exports = {
  name: "storage",
  description: "...",   // shown on the Plugins page
  apiVersion: 1,        // must match core's plugin API version, or core refuses to load it
  init(ctx) { ... },    // called once at startup, before the dashboard starts listening
  shutdown() { ... }    // optional, called on SIGTERM/SIGINT
};
```

## `ctx` reference (plugin API v1)

| Field | What it is |
| --- | --- |
| `ctx.bot` | `{ getBot(), getState(), resetSession(bot, reason), events, goals }` for the **storage bot**, the one chosen on the Bots page. It follows that choice automatically. `getBot()` is `null` while offline. |
| `ctx.bots` | `{ list(), storageBotId(), addStorageBotVeto(fn) }`. Every bot account. `fn(fromId, toId)` returns an error string to refuse a storage-bot change: storage uses this to block the switch while a transfer is unresolved. |
| `ctx.bots.visit(id)`, `.leave(id)`, `.stayOut(fn)`, `.secretPlaces(fn)` | Core rc.125, for a bot that is only in the game while a plugin needs it (Stash holder). `visit` logs it on without touching its Log in switch, `leave` logs it off and switches that off. With `stayOut(fn)`, `fn(id)` true keeps the bot out of "Log in all", the login times and the program's start. `secretPlaces(fn)` returns `[{ x, z, r }]`: coordinates near these are taken out of logs, errors and consoles. A Mineflayer bot with `torikSecret()` true doesn't show its position either. |
| `ctx.lib.items` | Core rc.125: what an item is, with the same fingerprint as the Storage plugin: `describe`, `fingerprint`, `stackSize`, `isShulker`, `inside`, `iconUrl`. |
| `ctx.navigation` | `{ navigate(bot, goal, opts), ready(bot) }`, with core's safety floor (`STORAGE_MIN_Y`). |
| `ctx.cancellation` | Cooperative cancellation for the running task: `check`, `navigationCheck`, `critical`, `network`, `bounded`, `sleep`, `activity`, `requested`, `CancelledError`. |
| `ctx.db` | The shared better-sqlite3 connection. Core owns the `tasks`, `settings` and `logs` tables. A plugin creates its own tables in `init` (storage: `src/database/schema.js`). |
| `ctx.log(level, message, details)` | Writes to the Logs page. `ctx.logScoped` adds a `[plugin]` prefix. |
| `ctx.config` | Core settings, frozen and read-only. Plugins read their own env vars (storage: `src/config/settings.js`). |
| `ctx.tasks.register(type, handler, options)` | Adds a task type. `handler(payload, task, report)` runs serially. The options are `priority` (lower runs first, default 1), `allowOpenWindow` (may start with a container or cursor item open), and `pauseOnCancel` (cancelling it pauses automation). |
| `ctx.tasks.addGate(fn)` | `fn(task)` returns an error string to fail a task before it starts, or `null`. Storage uses this for the transfer hold. |
| `ctx.tasks.*` | Also `enqueue`, `active(types)`, `list`, `busy`, `blocker`, `cancel`, `cancelAll`, `processQueue`, `events`, `automationPaused`, `pauseAutomation`, `resumeAutomation`. |
| `ctx.http` | An Express router mounted at `/api`, so `ctx.http.get("/chests", ...)` serves `/api/chests`. |
| `ctx.commands.register(name, fn)` | Adds a dashboard command (storage adds `scan` and `sort`). Throw an error with `.status` to choose the HTTP code. |
| `ctx.status.add(fn)` | `fn()` returns fields merged into `/api/status` and the socket `status` event. |
| `ctx.ui.addPage(route)` | Adds a dashboard route that serves the single-page app (storage adds `/storage` and `/chests`). |
| `ctx.schedule.tick(fn)` | Runs on core's 2-second scheduler, before the queue is polled. |
| `ctx.schedule.every(ms, fn)` | Its own interval, cleared on shutdown. |

## What moved where

- **Queue (`core/src/tasks/queue.js`)**: all the hardcoded storage logic is gone. The pieces now live in the plugin's `src/plugin/tasks.js`:
  - running `recover_sort` first, and letting it start with a window open, are now task options;
  - refusing tasks during a transfer hold is now a gate;
  - emptying the bot's inventory before a pickup, the hunger checkpoint, and the automatic sort recovery and retry now wrap the plugin's own handlers;
  - `reservedDeliveryQuantity` moved to `src/requests/reservations.js`.
- **Server (`core/src/server.js`)**: keeps the bot, chat, command, task, log and status routes, and the cancellation watchdog. The chest, item, icon, scan, sort, request, recovery, inventory and food routes moved to the plugin's `src/plugin/routes.js`. The scheduled checks (automatic recovery, automatic inventory emptying, idle eating, and the drop-off monitor) moved to `src/plugin/tasks.js`.
- **Database**: core creates `tasks`, `settings` and `logs`, plus the `tasks.progress` column. The plugin creates `chests`, `chest_contents` and `item_preferences`, and runs the chest and item-identity migrations. The SQL is unchanged, so an existing `storage.db` carries over.
- **Settings**: the drop-off, transfer, scan, auto-sort and auto-empty settings moved to the plugin's settings. `STORAGE_MIN_Y` is read by both: core uses it as the navigation safety floor.
- **Pause flag**: core calls it "automation paused". It keeps the old `dropoff_paused` key and the old function names as aliases.
- **API URLs did not change**, so the existing dashboard works as it is.

## Working on the plugin separately

`plugins/storage/` can be its own git repository. Clone it into `plugins/`, or point core at it with `PLUGIN_PATHS=/path/to/your/storage-plugin`. The plugin's tests load the real core cancellation module from `../../core` by default. Set `TORIKBOT_CORE=/path/to/core` if the plugin lives somewhere else.

## Not done yet

- **Dashboard UI**: the storage pages are still part of `core/public/js/app.js`. The next step is having the plugin serve its own script for the Storage and Chests pages.
- **Namespaced routes**: plugin routes are at `/api/...`, not `/api/storage/...`, so the dashboard didn't need changes. They could move to `/api/storage/...` together with the UI split.

## Dashboard layout: bots and roles

The dashboard opens on **All bots**. Picking a bot opens `/bot/<id>/<page>`, and the bot's menu depends on its **roles**:

- Every bot gets **Bot Control**.
- The storage bot has the `storage` role, which adds Overview, Item Storage, Chest Manager, Task Queue and Food & Settings. Those pages only appear while the storage plugin is on.
- Manage bots, Activity Log and Plugins are global pages, outside any bot.

To add a role for a future plugin:
1. Add an entry to `rolePages` in `core/public/js/app.js`: `{ plugin, label, home, pages }`.
2. Add its page sections to `index.html`.
3. Have `/api/bots` list the role on the bots that have it (`roles` in `core/src/bot/bots.js`).

Old links like `/overview` or `/chests` still work. They open that page for the storage bot.
