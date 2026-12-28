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

- `plugin-library/` holds one zip per plugin and an `index.json`, made by `node packaging/plugin-library.js <folder>`. The Plugins page adds and removes them with a click, without internet. Changes apply after a restart; saved data stays. Without that folder the page only has the on/off switches. `TORIKBOT_PLUGIN_LIBRARY` points somewhere else.
- A new install unpacks all of them, or none when `plugins-choice.txt` in the data folder says `none`. An install that already has plugins keeps them and gets their updates.
- A zip from the library is checked against its checksum. That shows it arrived undamaged; it is as trustworthy as the program it came with. Any other zip asks first, because a plugin can do anything TorikBot can.
- The same source gives the same zips, byte for byte, so anyone can check them.

## Working without the others

A plugin must work when the others aren't installed. It asks `globalThis.TorikBotShared` for them when it needs them, and core (`core/src/standalone/`) answers for three that are missing or off, marked `basic: true`:

| Missing | Core's stand-in |
| --- | --- |
| storage | Your chests: the owner picks chests to take from and put into. `storage.refresh(bot)` looks into the ones nobody opened lately; call it before planning. |
| inventory-drop | `homeDump`: the home command, then the nearest chest that takes items. |
| combat | `setOverride`: hits mobs in reach at a farm. |

`torikbot` in a plugin's `package.json` holds its `title`, `needs` (can't work without), `worksWith`, `chests` (`take`, `put`, `food`) and `without`: a sentence per missing plugin, shown on its page and in the library.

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
