// rc.60: tasks interrupted by a restart go back in the queue when their type allows it, and a
// shutdown stops the running task at a safe point, leaving it to resume on the next start.
const {test}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(':memory:');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
db.exec(`CREATE TABLE tasks(id INTEGER PRIMARY KEY,type TEXT,payload TEXT,status TEXT,result TEXT,error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,started_at TEXT,completed_at TEXT,progress TEXT,bot_id INTEGER,pin INTEGER);CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);`);
const add=(type,payload,status='running',progress=null)=>db.prepare('INSERT INTO tasks(type,payload,status,progress) VALUES(?,?,?,?)').run(type,JSON.stringify(payload),status,progress).lastInsertRowid;
const sortId=add('sort',{a:1}),deliverId=add('deliver',{quantity:100},'running',JSON.stringify({done:40})),eatId=add('eat',{}),pluginId=add('deliver',{quantity:5,requester:'crafting'}),tiredId=add('sort',{_resumed:5}),queuedId=add('sort',{},'queued');
let online=false;const bot={};stub('../src/database/database',db);stub('../src/bot/connection',{getBot:()=>bot,getState:()=>({status:online?'online':'offline'})});stub('../src/bot/bots',{storageBotId:()=>1,storageBotIds:()=>[1],get:()=>({account:{name:'Storage'},getBot:()=>bot,getState:()=>({status:online?'online':'offline'}),resetSession(){}})});stub('../src/bot/movement-test',{busy:()=>false});stub('../src/bot/commands',{isNavigating:()=>false});stub('../src/utils/logger',{log(){}});
const queue=require('../src/tasks/queue');const cancel=require('../src/tasks/cancellation');
const row=id=>db.prepare('SELECT * FROM tasks WHERE id=?').get(id);

test('interrupted tasks are failed until their type registers, then resume if it allows',()=>{
 assert.equal(row(sortId).status,'failed');assert.match(row(sortId).error,/Interrupted by restart/);
 queue.register('sort',async()=>({}),{resume:true});
 assert.equal(row(sortId).status,'queued');assert.equal(row(sortId).error,null);assert.equal(JSON.parse(row(sortId).payload)._resumed,1);
 assert.equal(row(tiredId).status,'failed','five restarts in a row: not again');
 assert.equal(row(queuedId).status,'queued');
});
test('resume function gets the last progress and can refuse',()=>{
 queue.register('deliver',async()=>({}),{resume:(p,t)=>p.requester?null:{...p,alreadyDelivered:JSON.parse(t.progress).done}});
 assert.equal(row(deliverId).status,'queued');assert.equal(JSON.parse(row(deliverId).payload).alreadyDelivered,40);assert.equal(JSON.parse(row(deliverId).progress).done,40,'progress kept');
 assert.equal(row(pluginId).status,'failed');
});
test('types without resume stay failed',()=>{queue.register('eat',async()=>({}));assert.equal(row(eatId).status,'failed');});
test('stop() asks the running task to stop; it stays running for the next start and nothing new starts',async()=>{
 db.exec("UPDATE tasks SET status='cancelled' WHERE status='queued'");
 let entered;const started=new Promise(r=>entered=r);
 queue.register('long',async()=>{entered();while(true){await new Promise(r=>setTimeout(r,20));cancel.check();}},{resume:true});
 online=true;const t=queue.enqueue('long',{});await started;queue.enqueue('long',{});
 const r=await queue.stop(2000);assert.equal(r.stopped,true);
 assert.equal(row(t.id).status,'running','left for the restart to resume');
 assert.equal(queue.active('long').filter(x=>x.status==='queued').length,1,'second task still queued');
 await queue.processQueue();assert.equal(queue.busy(),false);assert.equal(queue.isStopping(),true);
 assert.equal(queue.dropoffsPaused(),false,'a stop for restart does not pause automation');
});
