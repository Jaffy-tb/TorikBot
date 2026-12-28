// TorikBot core entry point. First installs a core update uploaded on the dashboard, if
// one is waiting (and puts the old core back if it fails), then starts TorikBot (app.js).
require("./system/timer-clamp");   // rc.70: timeouts over 2^31-1 ms wait the longest Node allows, not 1 ms
require("./system/core-guard").start(() => require("./app"));
