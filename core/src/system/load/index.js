"use strict";
// The Performance page's numbers (rc.148): meter.js measures, history.js remembers, machine.js looks
// at the computer, advice.js puts it in words. One of each per thread.
//
// Bots in threads of their own: each thread calls start() too, and the main thread adds it with
// addThread(name, minutes => report), where report is what that thread's report(minutes) gave (plain
// data, fit for postMessage). The page then shows every thread's bots in one list.
const switches = require("../../utils/core-switches");
const meter = require("./meter");
const { createHistory } = require("./history");
const advice = require("./advice");

const THREAD_WAIT_MS = 2000;
const threads = new Map();
let history = null, checker = null;

function follow() {
  if (switches.on.loadWatch === meter.isOn()) return;
  if (switches.on.loadWatch) meter.start(); else meter.stop();
}
function start() {
  if (!history) {
    history = createHistory();
    follow(); history.start();
    checker = setInterval(follow, 2000); checker.unref?.();
  }
  return api;
}
function stop() { clearInterval(checker); history?.stop(); history = null; meter.stop(); }

// The dashboard's own connections: Node opens those outside any work of ours.
function watchServer(server) { server.on("connection", socket => meter.tag(socket._handle, meter.PARTS.dashboard)); }

function addThread(name, read) { threads.set(name, read); return () => { if (threads.get(name) === read) threads.delete(name); }; }
const report = minutes => (history || start() && history).report(minutes);
// Every thread's report: [{ name, ...report }], the main one first. One that doesn't answer is left out.
async function reports(minutes) {
  const main = { name: null, ...report(minutes) };
  const others = await Promise.all([...threads].map(async ([name, read]) => {
    let t; const late = new Promise(r => { t = setTimeout(r, THREAD_WAIT_MS, null); });
    try { const r = await Promise.race([read(minutes), late]); return r ? { name, ...r } : { name, silent: true }; } catch { return { name, silent: true }; } finally { clearTimeout(t); }
  }));
  return [main, ...others];
}

const api = { start, stop, report, reports, addThread, watchServer, meter, advice };
module.exports = api;
