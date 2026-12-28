// Core task queue: { register, addGate, enqueue, active, list, busy, blocker, cancel,
// cancelAll, processQueue, events, automationPaused, pauseAutomation, resumeAutomation }
module.exports = require("./bridge").get().tasks;
