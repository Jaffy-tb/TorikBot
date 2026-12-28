const {test}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(':memory:');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
db.exec(`CREATE TABLE tasks(id INTEGER PRIMARY KEY,type TEXT,payload TEXT,status TEXT,result TEXT,error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,started_at TEXT,completed_at TEXT,progress TEXT,bot_id INTEGER,pin INTEGER);CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);`);
let online=false;const bot={};stub('../src/database/database',db);stub('../src/bot/connection',{getBot:()=>bot,getState:()=>({status:online?'online':'offline'})});stub('../src/bot/bots',{storageBotId:()=>1,storageBotIds:()=>[1],get:()=>({account:{name:'Storage'},getBot:()=>bot,getState:()=>({status:online?'online':'offline'}),resetSession(){}})});stub('../src/bot/movement-test',{busy:()=>false});stub('../src/bot/commands',{isNavigating:()=>false});stub('../src/utils/logger',{log(){}});
const queue=require('../src/tasks/queue');const cancel=require('../src/tasks/cancellation');
// Core knows no task types; register the ones these tests use, as a plugin would.
queue.register('sort_dropoffs',async()=>({}),{pauseOnCancel:true});queue.register('scan_all',async()=>({}));
test('queued cancellation is durable and pauses automatic drop-off work',()=>{const t=queue.enqueue('sort_dropoffs',{});assert.equal(queue.cancel(t.id).cancelled,true);assert.equal(queue.list()[0].status,'cancelled');assert.equal(queue.dropoffsPaused(),true);queue.resumeDropoffs();assert.equal(queue.dropoffsPaused(),false);});
test('running cancellation waits for critical section and then marks task cancelled',async()=>{let start,release;const started=new Promise(r=>start=r),wait=new Promise(r=>release=r);queue.register('sort_dropoffs',async()=>{await cancel.critical(async()=>{start();await wait;cancel.check();});cancel.check();});online=true;const t=queue.enqueue('sort_dropoffs',{});await started;assert.equal(queue.cancel(t.id).cancelled,true);assert.equal(queue.list()[0].status,'running');assert.equal(queue.list()[0].cancel_requested,true);const finished=new Promise(r=>{const listener=e=>{if(e.id===t.id&&e.status==='cancelled'){queue.events.off('changed',listener);r();}};queue.events.on('changed',listener);});release();await finished;assert.equal(queue.list()[0].status,'cancelled');assert.equal(queue.dropoffsPaused(),true);});

test('cancel all cancels queued tasks and pauses automatic work',()=>{online=false;const a=queue.enqueue('scan_all',{}),b=queue.enqueue('sort_dropoffs',{});const result=queue.cancelAll();assert.equal(result.cancelled,2);assert.equal(queue.list().find(t=>t.id===a.id).status,'cancelled');assert.equal(queue.list().find(t=>t.id===b.id).status,'cancelled');assert.equal(queue.dropoffsPaused(),true);});

test('sorting navigation is cancellable within verified batch ownership',async()=>{cancel.begin(101,'sort_dropoff');await cancel.critical(async()=>{cancel.request(101);assert.throws(()=>cancel.navigationCheck(),cancel.CancelledError);});cancel.end();});

test('idle queue does not take an invisible work lock; progress is published while a task runs',async()=>{
 online=true;await queue.processQueue();assert.equal(queue.busy(),false);
 let entered;const started=new Promise(r=>entered=r);let resume;const waiting=new Promise(r=>resume=r);
 queue.register('discover_scan',async(p,t,report)=>{report({phase:'discovery',done:2,total:10,found:19});cancel.activity('Walking to waypoint',{navigationTarget:'100, 100'});entered();await waiting;return {message:'Done'};});
 const task=queue.enqueue('discover_scan',{radius:16});await started;
 const progress=JSON.parse(queue.list().find(t=>t.id===task.id).progress);
 assert.equal(progress.done,2);assert.equal(progress.found,19);assert.equal(progress.stage,'Walking to waypoint');assert.ok(progress.updatedAt);
 const finished=new Promise(r=>{const listener=e=>{if(e.id===task.id&&e.status==='cancelled'){queue.events.off('changed',listener);r(e);}};queue.events.on('changed',listener);});
 queue.cancel(task.id);resume();const terminal=await finished;
 assert.equal(JSON.parse(terminal.progress).done,2);assert.equal(terminal.cancel_requested,false);
 
});

test('task options: priority, open-window exemption and gates',async()=>{
 online=false;queue.resumeAutomation();const order=[];
 queue.register('low',async()=>{order.push('low');return {};});
 queue.register('urgent',async()=>{order.push('urgent');return {};},{priority:0,allowOpenWindow:true});
 const removeGate=queue.addGate(t=>t.type==='gated'?'Refused by plugin gate':null);queue.register('gated',async()=>{order.push('gated');});
 queue.enqueue('low',{});queue.enqueue('gated',{});queue.enqueue('urgent',{});
 bot.currentWindow={};online=true;assert.equal(queue.blocker(),null,'urgent task may start with an open window');
 const done=new Promise(r=>{const l=e=>{if(e.type==='urgent'&&e.status==='completed'){queue.events.off('changed',l);r();}};queue.events.on('changed',l);});
 await queue.processQueue();await done;
 assert.deepEqual(order,['urgent'],'open window stops ordinary tasks');
 bot.currentWindow=null;await queue.processQueue();
 assert.deepEqual(order,['urgent','low']);
 assert.equal(queue.list().find(t=>t.type==='gated').error,'Refused by plugin gate');removeGate();
});
test('active() lists queued and running tasks by type',()=>{online=false;const t=queue.enqueue('scan_all',{});assert.ok(queue.active('scan_all').some(x=>x.id===t.id));assert.equal(queue.active('nope').length,0);queue.cancel(t.id);});
