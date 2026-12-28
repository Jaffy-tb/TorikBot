// Storage 1.23.4 (the owner 2026-12-16): the dumpchest is checked even while the bot is busy.
const {fakeCtx}=require('./helpers/host');
const {test}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);`);
let active=[],queued=[],busy=true;
stub('../src/host/database',db);stub('../src/host/logger',{log(){}});
stub('../src/host/connection',{getBot:()=>({}),getState:()=>({status:'online'})});
stub('../src/host/tasks',{...fakeCtx.tasks,busy:()=>busy,automationPaused:()=>false,active:types=>active.filter(t=>types==null||[].concat(types).includes(t.type)),enqueue:(type,payload)=>{const t={id:queued.length+10,type,status:'queued',payload};queued.push(t);active.push(t);return t;}});
stub('../src/storage/chest-registry',{list:()=>[{id:1,enabled:1,role:'dropoff'}]});
stub('../src/config/settings',{autoSort:true,dropMonitor:true,storageMinY:0});
const t=require('../src/plugin/tasks');

test('the Drop-Off check is queued while another task runs, once', () => {
  active=[{id:1,type:'storage_upkeep',status:'running'}];queued=[];
  t.dropoffMonitor();t.dropoffMonitor();
  assert.deepEqual(queued.map(q=>q.type),['monitor_dropoffs']);
});
test('long tasks pause right away for a queued sort, after 2 minutes for a plain check', () => {
  active=[{id:1,type:'consolidate_storage',status:'running'},{id:2,type:'monitor_dropoffs',status:'queued'}];
  assert.equal(t.dropoffWaiting(30000),false);assert.equal(t.dropoffWaiting(130000),true);
  assert.equal(t.sortFirst(30000),null);assert.ok(t.sortFirst(130000));
  active.push({id:3,type:'sort_dropoffs',status:'queued'});
  assert.equal(t.dropoffWaiting(1000),true);assert.ok(t.sortFirst(1000));
});
