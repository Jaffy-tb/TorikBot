require("dotenv").config();

const number = (value, fallback) => {
  if(value==null||String(value).trim()==="")return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

// Core bot settings only. Storage settings (drop-off, transfer, scan, auto-sort,
// STORAGE_MIN_Y) moved to plugins/storage/src/config/settings.js.
module.exports = {
  // MC_HOST, MC_PORT, BOT_OWNER and DASHBOARD_PASSWORD are only copied into the database
  // (system/env-import.js, web/auth.js); after that the saved values are used.
  host: process.env.MC_HOST || "",
  port: number(process.env.MC_PORT, 25565),
  // MC_USERNAME/MC_AUTH seed the first bot on a fresh install; after that, bots are managed on the Bots page.
  username: process.env.MC_USERNAME || "",
  auth: process.env.MC_AUTH || "microsoft",
  version: process.env.MC_VERSION || "auto",
  owner: process.env.BOT_OWNER || "",
  webPort: number(process.env.WEB_PORT, 3000),
  webHost: process.env.WEB_HOST || "0.0.0.0",
  // Windows and Linux programs: a named pipe that only its own window uses, instead of a network port.
  webPipe: process.env.TORIKBOT_PIPE || "",
  // Navigation safety floor. The storage plugin reads the same STORAGE_MIN_Y.
  storageMinY: Math.floor(number(process.env.STORAGE_MIN_Y || -64, -64)),
  autoStart: String(process.env.BOT_AUTO_START || "true").toLowerCase() === "true",
  dbPath: process.env.DB_PATH || "/app/data/storage.db",
  // Cached Microsoft sign-ins, one per account.
  authFolder: process.env.MC_AUTH_FOLDER || "/app/data/minecraft-auth",
  // Every folder in plugins/ is available automatically. PLUGIN_PATHS adds more
  // (comma-separated, absolute or relative to the project root), e.g. a plugin in its own repo.
  pluginPaths: (process.env.PLUGIN_PATHS || "").split(",").map(s => s.trim()).filter(Boolean),
  // Plugins that come with the program as zips (plugins/library.js); the folder may be missing.
  pluginLibrary: process.env.TORIKBOT_PLUGIN_LIBRARY || require("path").resolve(__dirname, "../../../plugin-library"),
  // Get plugins (plugins/store.js): where the website serves plugins, and the public keys that sign its list.
  // Without an address the page only offers the plugins that came with the program.
  pluginStore: { url: process.env.TORIKBOT_PLUGIN_STORE || "",
    keys: (process.env.TORIKBOT_PLUGIN_STORE_KEYS || "MCowBQYDK2VwAyEAJimDgIbz3KM1BOGd4jgQn3br8/nXBLdxIbHf1h/MfJM=").split(",").map(s => s.trim()).filter(Boolean) },
  // Set by docker-compose: the container restarts by itself when the app exits.
  // Windows and Linux programs: the dashboard answers on this computer only (web/local-only.js).
  localOnly: String(process.env.TORIKBOT_LOCAL_ONLY || "false").toLowerCase() === "true",
  supervised: String(process.env.TORIKBOT_SUPERVISED || "false").toLowerCase() === "true",
  // Locks the dashboard behind a password. Uploading plugins needs it set.
  dashboardPassword: process.env.DASHBOARD_PASSWORD || "",
  // Error reports: on unless switched off (Errors page, or TORIKBOT_REPORTS=on|off), after a notice on the dashboard.
  reportUrl: process.env.TORIKBOT_REPORT_URL || "https://www.toriknet.workers.dev/api/v1/reports"
};
