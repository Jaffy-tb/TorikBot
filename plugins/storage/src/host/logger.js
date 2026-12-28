module.exports = { log: (...args) => require("./bridge").get().log(...args) };
