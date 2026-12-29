// Task queue. Core owns ordering, status, progress, cancellation and the "one world action at a
// time per bot" rule. It knows nothing about storage: plugins register task types with options
// and may add gates that refuse to start a task.
// rc.65: one lane per storage bot (the storage bot and its helpers, Bots page). Each lane runs
// one task at a time for its bot; lanes run side by side. Task types say which lanes may run
// them (options.lanes), and enqueue(type, payload, { botId }) pins a task to one bot.
const { EventEmitter } = require("events");
const cancellation=require('./cancellation');
const context=require('./context');
// Every storage has a queue of its own (storages/index.js): its own database, its own bots, its own
// lanes. The module itself is the main storage's queue, made at the end of this file.
//   bots   { storageBotId(), storageBotIds(), get(id) } of that storage
//   manual true for the main queue: manual movement tests and walking hold its storage bot up
function createQueue({ db, log, bots, manual = false }) {
const events = new EventEmitter();
// Tasks still 'running' were stopped by a restart (or a crash). They are marked failed
// here; a task type registered with the resume option puts them back in the queue (rc.60).
const RESTART_ERROR='Interrupted by restart; reconcile inventory before retrying';
const MAX_RESUMES=5;
const interrupted=new Map(db.prepare("SELECT * FROM tasks WHERE status='running'").all().map(t=>[t.id,t]));
db.prepare("UPDATE tasks SET status='failed',error=?,completed_at=CURRENT_TIMESTAMP WHERE status='running'").run(RESTART_ERROR);
const handlers = new Map();
const gates = [];
let stopping = false;
const lanes = new Map();   // botId -> id of the task its lane runs now (null between tasks)
const primaryId = () => { try { return bots().storageBotId(); } catch { return null; } };
const workerIds = () => { try { return bots().storageBotIds ? bots().storageBotIds() : [primaryId()].filter(id => id != null); } catch { return []; } };
const sessionOf = id => { try { return bots().get(id); } catch { return null; } };

// options:
//   priority          lower runs first among queued tasks (default 1)
//   allowOpenWindow   may start while the bot has an open container or cursor item
//   pauseOnCancel     cancelling this task (even while queued) pauses automation
//   resume            a task of this type stopped by a restart goes back in the queue and runs
//                     again: true (same payload) or fn(payload, task) -> new payload, or null
//                     to leave it failed. task.progress holds its last progress report.
//   lanes             'primary' (default): only the storage bot runs it. 'any': the storage
//                     bot or any storage helper (rc.65)
//   exclusive         true or a group name: at most one task of the type (group) runs at a time
//                     across all lanes (rc.65)
function register(type, handler, options = {}) { handlers.set(type, { handler, options }); resumeInterrupted(type); }
function resumeInterrupted(type) {
  const resume = optionsFor(type).resume;
  for (const task of [...interrupted.values()].filter(t => t.type === type)) {
    interrupted.delete(task.id);
    if (!resume) continue;
    let payload = null;
    try {
      const before = JSON.parse(task.payload || '{}');
      if ((before._resumed || 0) >= MAX_RESUMES) { log('warn', `Task #${task.id} (${type}) has already been resumed after ${MAX_RESUMES} restarts; not resuming it again`); continue; }
      payload = typeof resume === 'function' ? resume(before, task) : before;
      if (payload) payload = { ...payload, _resumed: (before._resumed || 0) + 1 };
    } catch (e) { log('warn', `Task #${task.id} (${type}) could not be resumed after the restart`, { error: e.message }); }
    if (!payload) continue;
    const r = db.prepare("UPDATE tasks SET status='queued',payload=?,error=NULL,started_at=NULL,completed_at=NULL WHERE id=? AND status='failed' AND error=?")
      .run(JSON.stringify(payload), task.id, RESTART_ERROR);
    if (r.changes) { log('info', `Task #${task.id} (${type}) was interrupted by the restart; it carries on where it stopped`); events.emit('changed', db.prepare('SELECT * FROM tasks WHERE id=?').get(task.id)); }
  }
}
// gate(task) returns an error string to fail the task before it starts, or null.
function addGate(gate) { gates.push(gate); return () => { const i = gates.indexOf(gate); if (i >= 0) gates.splice(i, 1); }; }
const optionsFor = type => handlers.get(type)?.options || {};
const priorityOf = type => optionsFor(type).priority ?? 1;

// opts.botId pins the task to that bot (it runs only in that bot's lane).
function enqueue(type, payload, opts = {}) {
  const pin = opts?.botId == null ? null : Number(opts.botId);
  const result = db.prepare("INSERT INTO tasks(type,payload,status,pin) VALUES(?,?,'queued',?)")
    .run(type, JSON.stringify(payload || {}), pin);
  const task = db.prepare("SELECT * FROM tasks WHERE id=?").get(result.lastInsertRowid);
  events.emit("changed", task);
  processQueue().catch(e=>log("error","Queue processing failed",{error:e.message}));
  return task;
}
// Queued or running tasks, optionally limited to some types.
function active(types) {
  const rows = db.prepare("SELECT * FROM tasks WHERE status IN ('queued','running') ORDER BY id").all();
  if (types == null) return rows;
  const wanted = new Set([].concat(types));
  return rows.filter(t => wanted.has(t.type));
}
const groupOf = type => { const x = optionsFor(type).exclusive; return x === true ? type : x || null; };
// The next task this bot's lane may start: pinned to it, or unpinned and allowed in its lane,
// and not in an exclusive group another lane is running.
function nextTask(botId = primaryId()){
  const queued = db.prepare("SELECT * FROM tasks WHERE status='queued' ORDER BY id").all();
  const primary = primaryId(), busyGroups = new Set();
  for (const [id, taskId] of lanes) if (taskId != null && id !== botId) { const t = db.prepare("SELECT type FROM tasks WHERE id=?").get(taskId); const g = t && groupOf(t.type); if (g) busyGroups.add(g); }
  const fits = t => {
    if (t.pin != null) return t.pin === botId;
    if (botId !== primary && optionsFor(t.type).lanes !== 'any') return false;
    const g = groupOf(t.type); return !g || !busyGroups.has(g);
  };
  // Array sort is stable, so equal priorities keep id order.
  return queued.filter(fits).sort((a,b)=>priorityOf(a.type)-priorityOf(b.type))[0];
}
const dirtyInventory = bot => !!(bot?.currentWindow||bot?.inventory?.selectedItem);
function blocker(botId = primaryId()){
 const session = sessionOf(botId), bot = session?.getBot?.() || null;
 if(!session||session.getState().status!=='online')return 'Waiting for bot to connect and spawn';
 if(bot?.torikHold)return 'Waiting: the bot is hiding at spawn (someone traced its connection)';
 if(dirtyInventory(bot)){const next=nextTask(botId);if(!next||!optionsFor(next.type).allowOpenWindow)return 'Bot has an open container or cursor item; inspect/reconcile before new tasks';}
 if(manual&&botId===primaryId()){
  if(require('../bot/movement-test').busy())return 'Waiting for manual movement test';
  if(require('../bot/commands').isNavigating())return 'Waiting for manual navigation to finish; use Stop moving if stuck';
 }
 return null;
}
function gateError(task, botId){
  return context.run(botId, () => {
    for (const gate of gates) {
      let error = null;
      try { error = gate(task, botId); } catch (e) { error = e.message; }
      if (error) return error;
    }
    return null;
  }, { cancel: null });
}
const isWorker = id => workerIds().includes(id);
// Starts every storage bot's lane that has work and isn't running. Never runs inside a task's
// context, even when a task's enqueue() called it.
function processQueue() {
  return context.detach(() => {
    if (stopping) return Promise.resolve();
    // Tasks pinned to a bot that no longer is a storage bot would wait forever.
    try {
      const workers = workerIds();
      for (const t of db.prepare("SELECT * FROM tasks WHERE status='queued' AND pin IS NOT NULL").all()) {
        if (workers.includes(t.pin)) continue;
        db.prepare("UPDATE tasks SET status='cancelled',error=?,completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'").run('That bot no longer does storage work', t.id);
        events.emit('changed', db.prepare('SELECT * FROM tasks WHERE id=?').get(t.id));
      }
    } catch (e) { log('warn', 'Queue check failed', { error: e.message }); }
    return Promise.all(workerIds().map(id => runLane(id).catch(e => log('error', 'Queue processing failed', { error: e.message, bot: id }))));
  });
}
async function runLane(botId) {
  if (stopping || lanes.has(botId) || blocker(botId) || !nextTask(botId)) return;
  const session = sessionOf(botId);
  const initialBot = session?.getBot?.();
  // A completed/failed pathfinder goal can remain set even when no navigation owns it.
  if(initialBot?.pathfinder?.goal){initialBot.pathfinder.setGoal(null);initialBot.clearControlStates();}
  lanes.set(botId, null);
  try {
    while (!stopping && isWorker(botId) && session.getState().status === "online") {
      const bot = session.getBot();
      const task = nextTask(botId);
      if (!task || bot?.torikHold) break;
      if(dirtyInventory(bot)&&!optionsFor(task.type).allowOpenWindow)break;
      const refused = gateError(task, botId);
      if (refused) { db.prepare("UPDATE tasks SET status='failed',error=?,bot_id=?,completed_at=CURRENT_TIMESTAMP WHERE id=?").run(refused,botId,task.id); events.emit("changed",{...task,status:"failed",error:refused,bot_id:botId}); log("warn",`Task #${task.id} blocked: ${refused}`); continue; }
      const entry = handlers.get(task.type);
      if (!entry) {
        db.prepare("UPDATE tasks SET status='failed',error=?,completed_at=CURRENT_TIMESTAMP WHERE id=?")
          .run("No handler registered for task type " + task.type, task.id);
        continue;
      }
      db.prepare("UPDATE tasks SET status='running',bot_id=?,started_at=CURRENT_TIMESTAMP WHERE id=?").run(botId, task.id);
      lanes.set(botId, task.id);
      let progressState={phase:'starting',stage:'Starting '+task.type,updatedAt:new Date().toISOString()};
      const publish = () => {
        db.prepare("UPDATE tasks SET progress=? WHERE id=? AND status='running'").run(JSON.stringify(progressState),task.id);
        events.emit('progress',{...db.prepare('SELECT * FROM tasks WHERE id=?').get(task.id),cancel_requested:cancellation.requested(task.id)});
      };
      const cancelEntry = cancellation.begin(task.id,task.type,(stage,details)=>{progressState={...progressState,...details,stage,updatedAt:new Date().toISOString()};publish();},{botId,scoped:true});
      publish();
      events.emit("changed", {...db.prepare('SELECT * FROM tasks WHERE id=?').get(task.id),cancel_requested:false});
      const who = workerIds().length > 1 ? ` on ${session.account?.name || 'bot ' + botId}` : '';
      log("info",`Task #${task.id} started${who}: ${task.type}`);
      try {
        const report = progress => {
          progressState={...progress,updatedAt:new Date().toISOString()};publish();
        };
        const result = await context.run(botId, async () => {
          const r = await entry.handler(JSON.parse(task.payload), { ...task, bot_id: botId }, report);
          cancellation.check();
          return r;
        }, { cancel: cancelEntry });
        db.prepare("UPDATE tasks SET status='completed',result=?,completed_at=CURRENT_TIMESTAMP WHERE id=?")
          .run(JSON.stringify(result ?? {}), task.id);
        events.emit("changed", { ...db.prepare("SELECT * FROM tasks WHERE id=?").get(task.id), cancel_requested:false });
        log("info",`Task #${task.id} finished: ${result?.message || task.type}`);
      } catch (err) {
        if (stopping) {
          // TorikBot is shutting down: the row stays 'running', so the next start treats it as
          // interrupted and resumes it if its type allows. Plugins keep their own journals.
          events.emit("changed", { ...db.prepare("SELECT * FROM tasks WHERE id=?").get(task.id), cancel_requested:false });
          log("info",`Task #${task.id} stopped for the restart (${err.message}); it carries on when TorikBot is back`);
          continue;
        }
        const status=err instanceof cancellation.CancelledError||cancellation.requested(task.id)?"cancelled":"failed";
        if(status==='cancelled'){
          const live=session.getBot();
          // A stopped task must not leave an abandoned window blocking all future jobs.
          // Reset the session, not the cursor; plugins keep their own durable journals.
          if(dirtyInventory(live))session.resetSession?.(live,'Cancelled with unresolved inventory window');
        }
        db.prepare("UPDATE tasks SET status=?,error=?,completed_at=CURRENT_TIMESTAMP WHERE id=?").run(status,err.message,task.id);
        events.emit("changed", { ...db.prepare("SELECT * FROM tasks WHERE id=?").get(task.id), cancel_requested:false });
        log(status==="cancelled"?"info":"error",`Task #${task.id} ${status}: ${err.message}`);
      } finally { cancellation.end(cancelEntry); lanes.set(botId, null); }
    }
  } finally { lanes.delete(botId); }
}
// Shutdown (rc.60): start nothing new and ask the running task to stop at its next safe point
// (between clicks, before walking). Resolves once it has stopped, or after maxMs.
async function stop(maxMs = 10000) {
  stopping = true;
  const tasks = cancellation.list();
  const anyRunning = () => [...lanes.values()].some(id => id != null);
  if (!anyRunning() || !tasks.length) return { stopped: !anyRunning() };
  for (const task of tasks) { cancellation.request(task.id); log("info", `Stopping task #${task.id} (${task.type}) for the restart`); }
  const until = Date.now() + maxMs;
  while (anyRunning() && Date.now() < until) await new Promise(r => setTimeout(r, 100));
  return { stopped: !anyRunning(), task: tasks[0].id, tasks: tasks.map(t => t.id) };
}
const isStopping = () => stopping;
// Running first, then queued, then the newest finished ones: 100 rows at most. Two indexed
// reads (rc.64) instead of sorting the whole task history on every dashboard refresh.
function list() {
  const open = db.prepare("SELECT * FROM tasks WHERE status IN ('running','queued') ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END,id DESC LIMIT 100").all();
  const done = open.length >= 100 ? [] : db.prepare("SELECT * FROM tasks WHERE status NOT IN ('running','queued') ORDER BY id DESC LIMIT ?").all(100 - open.length);
  return open.concat(done).map(t=>({...t,cancel_requested:t.status==='running'&&cancellation.requested(t.id)}));
}
// busy(): the storage bot's lane runs a task (older callers mean the storage bot). busy(id): that
// bot's lane. anyBusy(): any lane.
function busy(botId = primaryId()) { return lanes.get(botId) != null; }
function anyBusy() { return [...lanes.values()].some(id => id != null); }
// Every storage bot's lane: { botId, primary, online, busy, taskId }.
function laneList() {
  const primary = primaryId();
  return workerIds().map(id => ({ botId: id, primary: id === primary, online: sessionOf(id)?.getState?.().status === 'online', busy: lanes.get(id) != null, taskId: lanes.get(id) ?? null }));
}
// Automatic work (anything plugins schedule on their own) can be paused by the user.
// The settings key keeps its rc.18 name so existing databases carry the flag over.
function pauseAutomation(){db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('dropoff_paused','1')").run();}
function automationPaused(){return !!db.prepare("SELECT value FROM settings WHERE key='dropoff_paused'").get();}
function resumeAutomation(){db.prepare("DELETE FROM settings WHERE key='dropoff_paused'").run();}
function cancel(id) {
 const task=db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
 if(!task||!['queued','running'].includes(task.status))return {cancelled:false,message:'Task is no longer queued or running'};
 if(task.status==='running'&&!cancellation.request(id))return {cancelled:false,message:'Task is no longer active'};
 if(task.status==='running'||optionsFor(task.type).pauseOnCancel)pauseAutomation();
 if(task.status==='queued')db.prepare("UPDATE tasks SET status='cancelled',completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'").run(id);
 if(task.status==='running'){try{const live=(task.bot_id!=null?sessionOf(task.bot_id):null)?.getBot?.()||require('../bot/connection').getBot();live?.pathfinder?.setGoal(null);live?.clearControlStates?.();}catch{}}
 events.emit('changed',{...db.prepare('SELECT * FROM tasks WHERE id=?').get(id),cancel_requested:task.status==='running'});
 return {cancelled:true,message:task.status==='queued'?'Task cancelled':'Cancellation requested; stopping movement and waiting briefly for in-flight clicks (session reset if needed)'};
}
function cancelAll(){
 pauseAutomation();const tasks=active();
 for(const task of tasks)cancel(task.id);
 return {cancelled:tasks.length,message:`Cancelled or requested cancellation for ${tasks.length} task(s); automatic work paused`};
}
return { register, addGate, enqueue, active, list, events, processQueue, busy, anyBusy, lanes: laneList, nextTask, cancel, cancelAll, blocker, stop, isStopping,
  automationPaused, pauseAutomation, resumeAutomation,
  // rc.18 names, kept so older callers keep working.
  dropoffsPaused: automationPaused, pauseDropoffs: pauseAutomation, resumeDropoffs: resumeAutomation };
}
module.exports = Object.assign(createQueue({ db: require("../database/database"), log: require("../utils/logger").log, bots: () => require('../bot/bots'), manual: true }), { createQueue });
