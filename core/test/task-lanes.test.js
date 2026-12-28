// rc.65: one queue lane per storage bot (storage bot + helpers), side by side.
const {test}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(':memory:');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
db.exec(`CREATE TABLE tasks(id INTEGER PRIMARY KEY,type TEXT,payload TEXT,status TEXT,result TEXT,error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,started_at TEXT,completed_at TEXT,progress TEXT,bot_id INTEGER,pin INTEGER);CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);`);
const mk=(id,name)=>{const bot={name,id};return {id,account:{name},bot,online:true,getBot(){return bot;},getState(){return {status:this.online?'online':'offline'};},resetSession(){}};};
const sessions=new Map([[1,mk(1,'Storage')],[2,mk(2,'Helper')]]);let helpers=[2];
stub('../src/database/database',db);stub('../src/bot/movement-test',{busy:()=>false});stub('../src/bot/commands',{isNavigating:()=>false});stub('../src/utils/logger',{log(){}});
stub('../src/bot/session',{goals:{}});
stub('../src/bot/bots',{storageBotId:()=>1,storageBotIds:()=>[1,...helpers],get:id=>sessions.get(Number(id))||null,list:()=>[...sessions.values()].map(s=>({id:s.id})),storageBot:()=>sessions.get(1),events:new (require('events'))()});
const connection=require('../src/bot/connection');
const queue=require('../src/tasks/queue');const cancel=require('../src/tasks/cancellation');
const until=(pred,ms=2000)=>new Promise((res,rej)=>{const t0=Date.now();const i=setInterval(()=>{if(pred()){clearInterval(i);res();}else if(Date.now()-t0>ms){clearInterval(i);rej(Error('timed out'));}},5);});
const statusOf=id=>db.prepare('SELECT * FROM tasks WHERE id=?').get(id);

test('two storage bots run shared tasks at the same time, each as its own bot', async () => {
  const seen=[];let release;const gate=new Promise(r=>release=r);
  queue.register('share',async(p,task)=>{seen.push({task:task.id,bot:connection.getBot().name,id:connection.botId()});await gate;return {};},{lanes:'any'});
  const a=queue.enqueue('share',{}),b=queue.enqueue('share',{});
  await until(()=>seen.length===2);
  assert.deepEqual(seen.map(s=>s.bot).sort(),['Helper','Storage']);
  assert.ok(seen.every(s=>s.id===(s.bot==='Storage'?1:2)));
  assert.equal(queue.busy(1),true);assert.equal(queue.busy(2),true);assert.equal(queue.anyBusy(),true);
  // Outside a task, the storage bot is meant.
  assert.equal(connection.getBot().name,'Storage');
  release();await until(()=>statusOf(a.id).status==='completed'&&statusOf(b.id).status==='completed');
  assert.notEqual(statusOf(a.id).bot_id,statusOf(b.id).bot_id);
});

test('storage-only task types stay on the storage bot; pinned tasks run only on their bot', async () => {
  const ran=[];
  queue.register('primary_only',async()=>{ran.push(['primary_only',connection.getBot().name]);return {};});
  queue.register('pinned',async()=>{ran.push(['pinned',connection.getBot().name]);return {};});
  const x=queue.enqueue('primary_only',{}),y=queue.enqueue('pinned',{},{botId:2});
  await until(()=>statusOf(x.id).status==='completed'&&statusOf(y.id).status==='completed');
  assert.deepEqual(ran.sort(),[['pinned','Helper'],['primary_only','Storage']]);
});

test('exclusive tasks never run on two bots at once', async () => {
  let inside=0,max=0;
  queue.register('solo',async()=>{inside++;max=Math.max(max,inside);await new Promise(r=>setTimeout(r,30));inside--;return {};},{lanes:'any',exclusive:true});
  const ids=[queue.enqueue('solo',{}),queue.enqueue('solo',{}),queue.enqueue('solo',{})].map(t=>t.id);
  await until(()=>ids.every(id=>statusOf(id).status==='completed'));
  assert.equal(max,1);
});

test('cancelling one bot\'s task leaves the other bot\'s task running', async () => {
  let releaseB;const holdB=new Promise(r=>releaseB=r);const started=new Set();
  queue.register('long',async(p,task)=>{started.add(task.id);if(p.who==='a'){for(;;){await cancel.sleep(10);cancel.check();}}await holdB;cancel.check();return {};},{lanes:'any'});
  const a=queue.enqueue('long',{who:'a'}),b=queue.enqueue('long',{who:'b'});
  await until(()=>started.size===2);
  assert.equal(queue.cancel(a.id).cancelled,true);
  await until(()=>statusOf(a.id).status==='cancelled');
  assert.equal(statusOf(b.id).status,'running');
  releaseB();await until(()=>statusOf(b.id).status==='completed');
  queue.resumeAutomation();
});

test('tasks pinned to a bot that stopped helping are cancelled, not left waiting', async () => {
  sessions.get(2).online=false;
  const t=queue.enqueue('pinned',{},{botId:2});
  helpers=[];await queue.processQueue();
  assert.equal(statusOf(t.id).status,'cancelled');
  assert.match(statusOf(t.id).error,/no longer does storage work/);
  helpers=[2];sessions.get(2).online=true;
});

test('gates see the bot the task would run on', async () => {
  const seen=[];const off=queue.addGate((task,botId)=>{if(task.type==='gated2')seen.push([botId,connection.botId()]);return null;});
  queue.register('gated2',async()=>({}),{lanes:'any'});
  const t=queue.enqueue('gated2',{},{botId:2});
  await until(()=>statusOf(t.id).status==='completed');off();
  assert.deepEqual(seen,[[2,2]]);
});

test('queue.stop() asks every lane to stop', async () => {
  const started=new Set();
  queue.register('forever',async(p,task)=>{started.add(task.id);for(;;){await cancel.sleep(10);cancel.check();}},{lanes:'any'});
  const a=queue.enqueue('forever',{}),b=queue.enqueue('forever',{});
  await until(()=>started.size===2);
  const r=await queue.stop(2000);
  assert.equal(r.stopped,true);assert.deepEqual(r.tasks.sort(),[a.id,b.id].sort());
  assert.equal(statusOf(a.id).status,'running');assert.equal(statusOf(b.id).status,'running');
});
