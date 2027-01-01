require('./helpers/host');const {test,beforeEach}=require('node:test');const assert=require('node:assert/strict');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
let chests,hold,attempts,batch,scan,transfers,locations,perform;
const bot={entity:{position:{x:0,y:64,z:0}}};
const chest=(id,role)=>({id,role,x:id,y:64,z:0,enabled:1,name:role+' '+id});
stub('../src/storage/chest-registry',{list:()=>chests});stub('../src/storage/inventory-index',{locations:()=>locations,boxes:()=>[]});
stub('../src/storage/chest-scanner',{scanOne:async c=>{const result=await scan(c);return {role:c.role,...result}}});
stub('../src/automation/batch-sort',{runBatch:async(b,c,p,o)=>{attempts.push(c.id);return batch(c,p,o);}});
stub('../src/storage/transfer',{fp:i=>i.name,transfer:async(b,s,d,f,n)=>{transfers.push([s.id,d.id,f,n]);return perform(s,d,f,n);}});
stub('../src/host/database',{prepare(){return {get:()=>hold?{value:'hold'}:undefined};}});stub('../src/host/logger',{log(){}});stub('../src/host/connection',{getBot:()=>bot});stub('../src/automation/food',{checkpoint:async()=>{}});
const {sortDropoff,sortAllDropoffs,monitorDropoffs}=require('../src/automation/sorting-engine');const {deliver}=require('../src/requests/delivery-manager');const cancel=require('../src/host/cancellation');
const empty={picked:0,moved:0,remaining:0,returned:0,full:false};
beforeEach(()=>{require('../src/config/click-mode').useMode('modern');chests=[chest(1,'dropoff'),chest(2,'dropoff'),chest(3,'storage'),chest(4,'storage'),chest(5,'bringto'),chest(6,'bringto')];hold=false;locations=[{chest_id:3,count:64}];perform=async(s,d,f,n)=>n;attempts=[];transfers=[];scan=async()=>{};batch=async()=>empty;cancel.end();});
test('all dump chests get a turn even if one is continuously refilled',async()=>{batch=async c=>c.id===1?{picked:64,moved:64,remaining:10,returned:0}:empty;const r=await sortAllDropoffs({});assert.equal(r.moved,64*50);assert.equal(r.partial,1);assert.deepEqual(attempts,[...Array(50).fill(1),2]);});
test('returned cargo stops the current dump without starving the next',async()=>{batch=async c=>c.id===1?{picked:10,moved:4,returned:6,remaining:6}:empty;const r=await sortAllDropoffs({});assert.equal(r.moved,4);assert.equal(r.partial,1);assert.deepEqual(attempts,[1,2]);});
test('inaccessible dump does not block remaining dumps',async()=>{batch=async c=>{if(c.id===1)throw Error('No path');return empty;};const r=await sortAllDropoffs({});assert.equal(r.failed,1);assert.deepEqual(attempts,[1,2]);});
test('ambiguous batch halts all sorting',async()=>{batch=async()=>{hold=true;throw Error('Pickup verification failed');};await assert.rejects(sortAllDropoffs({}),/Pickup verification failed/);assert.deepEqual(attempts,[1]);});
test('cancellation is propagated instead of being marked as an inaccessible chest',async()=>{cancel.begin(5);batch=async()=>{cancel.request(5);return empty;};await assert.rejects(sortAllDropoffs({}),cancel.CancelledError);assert.deepEqual(attempts,[1]);});
test('monitor refreshes all dumps without moving inventory',async()=>{const scanned=[];scan=async c=>scanned.push(c.id);await monitorDropoffs({});assert.deepEqual(scanned,[1,2]);assert.deepEqual(attempts,[]);});
test('delivery honors each selected Bring-To chest',async()=>{for(const id of [5,6])assert.equal((await deliver({fingerprint:'stone',quantity:4,destinationChestId:id})).deposited,4);assert.deepEqual(transfers.map(a=>a[1]),[5,6]);});

test('delivery skips unreachable source before pickup and selects alternate matching stock',async()=>{locations=[{chest_id:3,count:64},{chest_id:4,count:64}];perform=async(s,d,f,n)=>{if(s.id===3)throw Object.assign(Error('No path'),{safePreflight:true,transferStage:'source'});return n;};const r=await deliver({fingerprint:'stone',quantity:64,destinationChestId:5});assert.equal(r.deposited,64);assert.deepEqual(transfers.map(t=>t[0]),[3,4]);});
test('delivery does not retry another source after an ambiguous withdrawal',async()=>{locations=[{chest_id:3,count:64},{chest_id:4,count:64}];perform=async()=>{hold=true;throw Error('Unconfirmed withdrawal');};await assert.rejects(deliver({fingerprint:'stone',quantity:64,destinationChestId:5}),/Unconfirmed withdrawal/);assert.equal(transfers.length,1);});
test('monitor identifies only freshly observed nonempty Dump chests',async()=>{scan=async c=>({items:c.id===2?10:0});const r=await monitorDropoffs({});assert.deepEqual(r.nonempty,[2]);});
test('scheduled sorting services only the nonempty chest IDs selected by monitor',async()=>{await sortAllDropoffs({chestIds:[2]});assert.deepEqual(attempts,[2]);});
test('items that came back because Storage is full stay in the dump and are not carried back and forth',async()=>{
 const {clearNoRoom}=require('../src/automation/sorting-engine');clearNoRoom();chests=[chest(1,'dropoff'),chest(3,'storage')];
 const picks=[];batch=async(c,p,o)=>{const ok=['diamond_sword','stone'].filter(n=>o.pick({name:n}));picks.push(ok);return ok.includes('diamond_sword')?{picked:1,moved:0,returned:1,remaining:2,full:false,noRoom:[{fingerprint:'diamond_sword',name:'Diamond Sword'}]}:{picked:0,moved:0,returned:0,remaining:2,full:true};};
 const r1=await sortAllDropoffs({});assert.match(r1.message,/no Storage chest has room for Diamond Sword/);
 await sortAllDropoffs({});assert.deepEqual(picks[1],['stone'],'the sword is not picked up again');
 clearNoRoom();
});

test('classic mode makes at most 4 trips per dump',async()=>{require('../src/config/click-mode').useMode('classic');try{
 batch=async c=>c.id===1?{picked:64,moved:64,remaining:10,returned:0}:empty;const r=await sortAllDropoffs({});assert.deepEqual(attempts,[1,1,1,1,2]);assert.equal(r.moved,64*4);}finally{require('../src/config/click-mode').useMode('modern');}});

test('with shulker unpacking on, filled boxes are unpacked first and kept out of the normal pickup',async()=>{
 const calls=[];let boxesLeft=2;
 stub('../src/automation/shulker-unpack',{enabled:()=>true,filled:i=>i.name==='full_box',
  fromDump:async()=>{calls.push('unpack');const n=boxesLeft;boxesLeft=0;return {boxes:n,items:n*10,reason:'none left'};}});
 stub('../src/automation/self-sort',{hasCargo:()=>false,sortOwnInventory:async()=>{calls.push('store');return {moved:20,remaining:0};}});
 try{
  chests=[chest(1,'dropoff'),chest(3,'storage')];let picks=null;
  batch=async(c,p,o)=>{calls.push('batch');picks=['full_box','stone'].filter(n=>o.pick({name:n}));return empty;};
  const r=await sortDropoff({dropoffChestId:1});
  assert.deepEqual(picks,['stone']);
  assert.deepEqual(calls,['unpack','store','batch','unpack']);
  assert.equal(r.moved,20);assert.match(r.message,/2 shulker box\(es\) unpacked/);
 }finally{delete require.cache[require.resolve('../src/automation/shulker-unpack')];delete require.cache[require.resolve('../src/automation/self-sort')];}
});

// 1.29.27, live 2027-01-01: the refill of an empty Food chest waited behind one Drop-Off sort for over half an hour.
test('a waiting Food chest refill goes in between two sorting trips, once',async()=>{
 const fc=require('../src/automation/food-chest'),was=fc.between;let waiting=false;fc.between=async()=>{if(!waiting)return false;waiting=false;attempts.push('refill');return true;};
 try{let n=0;batch=async c=>{if(c.id!==1)return empty;if(++n===2)waiting=true;return n<4?{...empty,picked:64,moved:64,remaining:9}:empty;};const r=await sortAllDropoffs({});assert.deepEqual(attempts,[1,1,'refill',1,1,2]);assert.equal(r.moved,192);}finally{fc.between=was;}
});
