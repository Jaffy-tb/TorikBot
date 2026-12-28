// Shared SQLite connection (better-sqlite3 API). The plugin owns its own tables
// (see ../database/schema.js) and may read core's tasks/settings tables.
module.exports = require("./bridge").get().db;
