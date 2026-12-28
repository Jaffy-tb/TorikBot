// storage 1.23.0: a restart in the middle of a transfer is cleaned up on its own, and an
// interrupted delivery carries on from what had already arrived.
require('./helpers/host');
const {test,beforeEach}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE tasks(id INTEGER PRIMARY KEY,type TEXT,payload TEXT,status TEXT,result TEXT,error TEXT,created_at TEXT,started_at TEXT,completed_at TEXT,progress TEXT);CREATE TABLE chests(id INTEGER PRIMARY KEY,last_scanned_at TEXT);`);
const bot={entity:{},currentWindow:null,inventory:{selectedItem:null}};
let chests,unreachable,snapped,resumed;
stub('../src/host/database',db);stub('../src/host/logger',{log(){}});
stub('../src/host/connection',{getBot:()=>bot,getState:()=>({status:'online'})});
stub('../src/storage/chest-registry',{list:()=>Object.keys(chests).map(id=>({id:Number(id),name:'chest '+id,enabled:1,role:'storage'}))});
stub('../src/storage/transfer',{fp:i=>i.name,playerSlots:()=>[],playerCount:()=>0,recentChests:()=>[],settleRecoveryWindow:async()=>null,syncWindow:async()=>{},
 snapshot:c=>{snapped.push(c.id);return c;},invalidate:c=>db.prepare('INSERT OR REPLACE INTO chests(id,last_scanned_at) VALUES(?,NULL)').run(c.id),
 withWindow:async(b,c,fn)=>{if(unreachable.has(c.id))throw Error('No unobstructed standing position');return fn({containerItems:()=>chests[c.id].map(([name,count])=>({name,count}))});}});
stub('../src/automation/shulker-unpack',{resume:async()=>{resumed++;return 0;}});
stub('../src/automation/self-sort',{sortOwnInventory:async()=>({moved:7,remaining:0,message:'ok'})});
const recovery=require('../src/automation/sort-recovery');const cancel=require('../src/host/cancellation');
const setHold=j=>db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('transfer_hold',?)").run(JSON.stringify(j));
const getHold=()=>recovery.hold();
const task=payload=>db.prepare("INSERT INTO tasks(type,payload,status) VALUES('deliver',?,'queued')").run(JSON.stringify(payload)).lastInsertRowid;
const payloadOf=id=>JSON.parse(db.prepare('SELECT payload FROM tasks WHERE id=?').get(id).payload);
beforeEach(()=>{db.exec("DELETE FROM settings;DELETE FROM tasks;DELETE FROM chests");chests={1:[['stone',128]],2:[]};unreachable=new Set();snapped=[];resumed=0;cancel.end();});

test('markRestarted flags any hold kind for automatic cleanup, three tries at most',()=>{
 assert.equal(recovery.markRestarted(),false);
 setHold({kind:'delivery_batch',source:1,destination:2});assert.equal(recovery.canAutoRecover(),false,'a delivery hold needs a person without a restart');
 assert.equal(recovery.markRestarted(),true);assert.equal(recovery.canAutoRecover(),true);assert.equal(recovery.restartHold(),true);
 setHold({...getHold(),restartAttempts:3});assert.equal(recovery.restartHold(),false);
});
test('restart mid-deposit: what reached the Bring-To chest is credited to the queued delivery',async()=>{
 const id=task({fingerprint:'stone',quantity:500,destinationChestId:2,alreadyDelivered:64});
 chests[2]=[['stone',10+40]];
 setHold({kind:'delivery_batch',taskId:id,per:1,source:1,destination:2,fingerprint:'stone',amount:128,confirmedPicked:128,destBefore:10,phase:'pending',operation:'deposit'});recovery.markRestarted();
 const r=await recovery.recoverAndUnload(bot);
 assert.equal(r.delivered,40);assert.equal(payloadOf(id).alreadyDelivered,104);assert.equal(getHold(),null);assert.deepEqual(snapped.sort(),[1,2]);assert.equal(resumed,1);assert.equal(r.moved,7,'carried items stored afterwards');
});
test('restart after a verified deposit of a packed shulker box counts its items',async()=>{
 const id=task({fingerprint:'stone',quantity:5000,destinationChestId:2});
 setHold({kind:'delivery_batch',taskId:id,per:1728,source:1,destination:2,fingerprint:'box',amount:1,confirmedPicked:1,confirmedDelivered:1,destBefore:0,phase:'verified',operation:'deposit'});recovery.markRestarted();
 const r=await recovery.afterRestart(bot);assert.equal(r.delivered,1728);assert.equal(payloadOf(id).alreadyDelivered,1728);
});
test('restart during the pickup: nothing delivered, chests rechecked, hold cleared',async()=>{
 const id=task({fingerprint:'stone',quantity:64,destinationChestId:2});
 setHold({kind:'delivery_batch',taskId:id,source:1,destination:2,fingerprint:'stone',amount:64,confirmedPicked:32,phase:'verified',operation:'pickup'});recovery.markRestarted();
 const r=await recovery.afterRestart(bot);assert.equal(r.delivered,0);assert.equal(payloadOf(id).alreadyDelivered,undefined);assert.equal(getHold(),null);
});
test('a chest it cannot reach is marked for a rescan and does not block the cleanup',async()=>{
 unreachable.add(1);setHold({kind:'sort_batch',source:1,destination:2,affected:[1,2],cargo:[{fingerprint:'stone',count:64,baseline:0}],phase:'verified'});recovery.markRestarted();
 const r=await recovery.afterRestart(bot);assert.deepEqual(r.missed,['chest 1']);assert.equal(getHold(),null);
 assert.ok(db.prepare('SELECT 1 FROM chests WHERE id=1 AND last_scanned_at IS NULL').get());
});
test('an unreachable Bring-To chest counts the interrupted trip as not delivered',async()=>{
 const id=task({fingerprint:'stone',quantity:64,destinationChestId:2});unreachable.add(2);
 setHold({kind:'delivery_batch',taskId:id,source:1,destination:2,fingerprint:'stone',amount:64,confirmedPicked:64,destBefore:0,phase:'pending',operation:'deposit'});recovery.markRestarted();
 const r=await recovery.afterRestart(bot);assert.equal(r.delivered,0);assert.equal(getHold(),null);
});
test('resume rules: dashboard deliveries carry on from their progress, plugin deliveries do not',()=>{
 const {resumeDelivery,RESUME}=require('../src/plugin/tasks');
 assert.equal(resumeDelivery({quantity:9,requester:'crafting #3'},{progress:'{}'}),null);
 assert.equal(resumeDelivery({quantity:500},{progress:JSON.stringify({phase:'delivery',done:192})}).alreadyDelivered,192);
 assert.equal(resumeDelivery({quantity:500,alreadyDelivered:200},{progress:JSON.stringify({phase:'delivery',done:64})}).alreadyDelivered,200);
 for(const t of ['sort_dropoffs','consolidate_storage','storage_upkeep','sort_inventory'])assert.ok(RESUME.includes(t));
 assert.ok(!RESUME.includes('monitor_dropoffs')&&!RESUME.includes('auto_eat'));
});
test('reservations count what a resumed delivery already handed over',()=>{
 const tasks=require('../src/host/tasks');const orig=tasks.active;
 tasks.active=()=>[{type:'deliver',status:'queued',payload:JSON.stringify({fingerprint:'stone',quantity:500,alreadyDelivered:200})}];
 try{assert.equal(require('../src/requests/reservations').reservedDeliveryQuantity('stone'),300);}finally{tasks.active=orig;}
});
test('a hold left over from a failed transfer is cleaned up automatically, not left for a person (1.24.2)',async()=>{
 setHold({kind:'delivery_batch',source:1,destination:2,fingerprint:'stone',amount:64,phase:'pending',operation:'pickup'});
 assert.equal(recovery.leftover(),true);assert.equal(recovery.markLeftover(),true);
 assert.equal(recovery.restartHold(),true);assert.equal(getHold().leftover,true);
 const r=await recovery.recoverAndUnload(bot);
 assert.equal(getHold(),null);assert.match(r.message,/left over from an earlier failure/);
 setHold({kind:'sort_batch',cargo:[]});assert.equal(recovery.leftover(),false,'a sorting hold gets the strict reconcile first');
 setHold({kind:'sort_batch',cargo:[],autoRecoveryAttempted:true});assert.equal(recovery.leftover(),true);
});
test('after three failed clean-ups it tries again 10 minutes after the last one',()=>{
 setHold({kind:'food_restock',restarted:true,restartAttempts:3,lastAttemptAt:Date.now()-60000});assert.equal(recovery.restartHold(),false);
 setHold({kind:'food_restock',restarted:true,restartAttempts:3,lastAttemptAt:Date.now()-11*60000});assert.equal(recovery.restartHold(),true);
});
