// Which bots run in this thread. Without threads (threads/hub.js) that is every bot. bots.js asks
// this for each bot it sets up; one that runs elsewhere gets a stand-in (far-bot.js).
const { createFar } = require("./far-bot");
let isHere = () => true, storageHere = () => true, send = () => {}, claim = () => {};
module.exports = {
  use(o) { ({ isHere = isHere, storageHere = storageHere, send = send, claim = claim } = o); },
  here: id => isHere(Number(id)),
  far: account => createFar(account, (what, ...args) => send(account.id, what, args)),
  storageHere: id => storageHere(Number(id)),   // the same for storages of their own (storages/index.js)
  claim: id => !!claim(Number(id)),     // a bot that a thread made runs there: true when it is this thread's now
  reset() { isHere = () => true; storageHere = () => true; send = () => {}; claim = () => {}; }
};
