// Ported from the rc.18 core queue tests: behaviour that moved into the plugin.
const {fakeCtx,cancellation}=require('./helpers/host');
const {test}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);`);
const bot={};let active=[];
stub('../src/host/database',db);stub('../src/host/logger',{log(){}});
stub('../src/host/connection',{getBot:()=>bot,getState:()=>({status:'online'})});
stub('../src/host/tasks',{...fakeCtx.tasks,active:types=>active.filter(t=>types==null||[].concat(types).includes(t.type))});
stub('../src/storage/chest-registry',{list:()=>[]});
let preflight=async()=>({remaining:0}),checkpoint=async()=>{};
stub('../src/automation/self-sort',{sortOwnInventory:(...a)=>preflight(...a)});
stub('../src/automation/food',{checkpoint:(...a)=>checkpoint(...a),idle:async()=>{}});
const {prepared}=require('../src/plugin/tasks');
const run=(type,handler,id=1)=>{cancellation.begin(id,type,()=>{});return prepared(type,handler)({}, {id,type}, ()=>{}).finally(()=>cancellation.end());};

test('inventory cleanup happens before pickup handler or food checkpoint',async()=>{
 const calls=[];preflight=async()=>{calls.push('empty');return {remaining:0};};checkpoint=async()=>{calls.push('food');};
 await run('sort_dropoff',async()=>{calls.push('pickup');return {};});
 assert.deepEqual(calls,['empty','food','pickup']);
 preflight=async()=>({remaining:0});checkpoint=async()=>{};
});
test('pickup refuses to start while own inventory cannot be emptied',async()=>{
 preflight=async()=>({remaining:3,message:'3 items left'});
 await assert.rejects(run('deliver',async()=>({})),/cannot start another pickup/);
 preflight=async()=>({remaining:0});
});
test('sorting task automatically reconciles once and retries with fresh state',async()=>{
 let calls=0,recovered=0;
 stub('../src/automation/sort-recovery',{canAutoRecover:()=>true,recoverAndUnload:async()=>{recovered++;db.prepare("DELETE FROM settings WHERE key='transfer_hold'").run();},markAttempted(){}});
 const result=await run('sort_dropoff',async()=>{if(++calls===1){db.prepare("INSERT INTO settings(key,value) VALUES('transfer_hold','{}')").run();throw Error('Slot changed before click');}return {message:'retried'};});
 assert.equal(result.message,'retried');assert.equal(calls,2);assert.equal(recovered,1);
});
test('deliveries are never replayed by automatic recovery',async()=>{
 let calls=0;
 await assert.rejects(run('deliver',async()=>{calls++;db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('transfer_hold','{}')").run();throw Error('boom');}),/boom/);assert.equal(calls,1);
 db.prepare("DELETE FROM settings WHERE key='transfer_hold'").run();
});
test('discovery bypasses pre-handler hunger gate',async()=>{
 checkpoint=async()=>{throw Error('No food yet');};
 assert.equal((await run('discover_scan',async()=>({message:'Done'}))).message,'Done');
 await assert.rejects(run('sort_dropoffs',async()=>({})),/No food yet/);
 checkpoint=async()=>{};
});
test('queued requests reserve only their own exact variant and cancellation releases reservation',()=>{
 const {reservedDeliveryQuantity}=require('../src/requests/reservations');
 active=[{id:1,type:'deliver',status:'queued',payload:JSON.stringify({fingerprint:'stone',quantity:100})},{id:2,type:'deliver',status:'queued',payload:JSON.stringify({fingerprint:'stone',quantity:200})},{id:3,type:'deliver',status:'queued',payload:JSON.stringify({fingerprint:'other',quantity:30})}];
 assert.equal(reservedDeliveryQuantity('stone'),300);active=active.filter(t=>t.id!==1);assert.equal(reservedDeliveryQuantity('stone'),200);
 active=[{id:4,type:'deliver',status:'running',payload:JSON.stringify({fingerprint:'stone',quantity:50}),progress:JSON.stringify({phase:'delivery',done:20,carried:10})}];
 assert.equal(reservedDeliveryQuantity('stone'),20,'running delivery reserves only what is not yet accounted for');
 active=[];assert.equal(reservedDeliveryQuantity('stone'),0);
});
test('a hold left by a restart is cleaned up before the next task, and a delivery gets its count back (1.23.0)',async()=>{
 const calls=[];let restart=true;
 stub('../src/automation/sort-recovery',{restartHold:()=>restart,canAutoRecover:()=>false,markAttempted(){},recoverAndUnload:async()=>{calls.push('cleanup');restart=false;return {taskId:1,delivered:40};}});
 let got;await run('deliver',async p=>{calls.push('deliver');got=p;return {};});
 assert.deepEqual(calls,['cleanup','deliver']);assert.equal(got.alreadyDelivered,40);
 calls.length=0;await run('sort_dropoff',async()=>{calls.push('sort');return {};});assert.deepEqual(calls,['sort'],'no hold: no cleanup');
});
test('a request starts after a leftover hold is cleaned up, instead of being refused (1.24.2)',async()=>{
 db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('transfer_hold','{\"kind\":\"delivery_batch\"}')").run();
 const calls=[];let restart=false;
 stub('../src/automation/sort-recovery',{leftover:()=>true,markLeftover(){restart=true;},restartHold:()=>restart,canAutoRecover:()=>restart,markAttempted(){},
  recoverAndUnload:async()=>{calls.push('cleanup');restart=false;db.prepare("DELETE FROM settings WHERE key='transfer_hold'").run();return {};}});
 await run('deliver',async()=>{calls.push('deliver');return {};});
 assert.deepEqual(calls,['cleanup','deliver']);
});
