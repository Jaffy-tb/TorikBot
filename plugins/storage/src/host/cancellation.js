// Cooperative cancellation for the running task (check, critical, network, sleep, ...).
module.exports = require("./bridge").get().cancellation;
