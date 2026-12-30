// An add-on of the program that needs to know about bots in threads puts a file addon.js next to this
// one. All of it is optional:
//   main({ bus, shared, db, app, bots, log, ... })   once, in the main program
//   thread({ bus, shared, db, own })                 once, in each thread
//   mark(req)          what a thread has to know about who sent this request (JSON), or null
//   accept(req, mark)  the same in the thread, before the request is answered there
//   answer(req, data)  the thread's JSON answer as it goes out
let found = null;
module.exports = () => {
  if (!found) try { found = require("./addon"); } catch (e) { if (e.code !== "MODULE_NOT_FOUND" || !/addon'/.test(e.message)) throw e; found = {}; }
  return found;
};
