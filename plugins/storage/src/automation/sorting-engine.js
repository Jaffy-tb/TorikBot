const holds=require('../storage/holds');
const registry=require('../storage/chest-registry');
const {scanOne}=require('../storage/chest-scanner');
const {runBatch}=require('./batch-sort');
const db=require('../host/database');
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const label=c=>c.detected_name||c.name;
const hold=()=>holds.get();
const active=role=>registry.list().filter(c=>c.enabled&&c.role===role);
const nearest=(p,a,b)=>Math.hypot(a.x-p.x,a.y-p.y,a.z-p.z)-Math.hypot(b.x-p.x,b.y-p.y,b.z-p.z);
// Items that came back from a trip because no Storage chest had room. They stay in the
// Drop-Off chest and are not picked up again for a while, so the bot doesn't carry the
// same items back and forth every pass. Forgotten after 10 minutes or once anything is
// stored, and cleared by Sort storage chests or a scan.
const noRoom=new Map();const NO_ROOM_MS=10*60*1000;
function skipNoRoom(i){const fp=require('../storage/transfer').fp(i);const r=noRoom.get(fp);if(!r)return false;if(Date.now()>r.until){noRoom.delete(fp);return false;}return true;}
function clearNoRoom(){noRoom.clear();}
const waitingForRoom=()=>[...noRoom.values()].filter(v=>Date.now()<=v.until).map(v=>v.name);
function assertOnline(bot){cancel.check();if(!bot?.entity||require('../host/connection').getBot()!==bot)throw Error('Bot disconnected during sorting');if(hold())throw Error('Transfer recovery required; reconcile before retrying');}
// Unpack the filled shulker boxes in a Drop-Off chest and store what came out (and the
// empty boxes). Returns ok:false to stop unpacking for this chest: single-item boxes are then
// stored packed, mixed boxes stay in the Drop-Off chest for the next sort (never stored).
// When unpacking mixed boxes in the Drop-Off last failed (1.24.3): mixed boxes aren't moved from
// Storage into the Drop-Off for 30 minutes after that, so they can't pile up there.
let unpackFailedAt=0;const unpackFailedRecently=()=>Date.now()-unpackFailedAt<30*60*1000;
async function unpackStep(bot,drop,update){
 const r=await unpackStepOnce(bot,drop,update);if(!r.ok)unpackFailedAt=Date.now();else if(r.boxes)unpackFailedAt=0;return r;
}
async function unpackStepOnce(bot,drop,update){
 const unpack=require('./shulker-unpack'),self=require('./self-sort');let moved=0,boxes=0;
 try{
  for(let k=0;k<10;k++){
   const u=await unpack.fromDump(bot,drop,p=>update({...p}));boxes+=u.boxes;
   const store=u.boxes||(u.reason!=='none left'&&self.hasCargo(bot)); // also puts back a box that could not be placed
   if(store){const s=await self.sortOwnInventory(bot,p=>update({...p,stage:'storing unpacked items: '+p.stage}));moved+=s.moved;if(s.remaining&&!s.moved){log('warn',`${label(drop)}: no room for the items from shulker boxes; mixed boxes stay in the Drop-Off chest`);return {ok:false,moved,boxes};}}
   if(u.reason==='none left')return {ok:true,moved,boxes};
   if(!u.boxes&&(!store||!/not enough free slots/.test(u.reason))){log('warn',`${label(drop)}: shulker boxes stay packed: ${u.reason}`);return {ok:false,moved,boxes};}
  }
  return {ok:true,moved,boxes};
 }catch(e){
  if(e instanceof cancel.CancelledError||hold()||bot.currentWindow||bot.inventory?.selectedItem||require('../host/connection').getBot()!==bot)throw e;
  log('warn',`${label(drop)}: stopped unpacking shulker boxes; mixed boxes stay in the Drop-Off chest for the next sort`,{error:e.message});return {ok:false,moved,boxes};
 }
}
async function sortDropoff({dropoffChestId},task,report=()=>{}){
 const bot=require('../host/connection').getBot();assertOnline(bot);
 const drop=active('dropoff').find(c=>c.id===Number(dropoffChestId));if(!drop)throw Error('Invalid or excluded Drop-Off chest');
 if(!active('storage').length)throw Error('No enabled Storage chests above the minimum Y');
 let moved=0,picked=0,remaining=0,batches=0,blocked=false,ignored=false,unpacked=0;
 const unpack=require('./shulker-unpack');let unpackOn=unpack.enabled();
 const update=p=>report({phase:'sorting',current:label(drop),done:moved,total:null,moved,picked,batches,...p});
 update({stage:'collecting'});
 // Keep making trips until the dump is empty. The cap only stops a dump that players keep
 // refilling from starving the other dumps forever.
 for(let i=0,max=require('../config/click-mode').classic()?4:50;i<max;i++){
  assertOnline(bot);
  if(i)await require('./food-chest').between(require('../host/tasks'),p=>update({stage:p.stage||'filling the Food chest'}));
  // Optional (off by default): empty filled shulker boxes first, then store what came out.
  // Checked before the first trip and again when a trip picks nothing (new boxes may have come).
  if(unpackOn&&i===0){const u=await unpackStep(bot,drop,update);moved+=u.moved;unpacked+=u.boxes;if(!u.ok)unpackOn=false;}
  const result=await runBatch(bot,drop,p=>update({...p,picked:picked+(p.picked||0),moved:moved+(p.moved||0),done:moved+(p.moved||0)}),{pick:i=>!skipNoRoom(i)&&!(unpackOn&&unpack.filled(i))&&!require('../storage/shulker-boxes').mixed(i,bot.registry)});
  if(result.moved>0)for(const [k,v] of noRoom)if(!(result.noRoom||[]).some(x=>x.fingerprint===k))noRoom.delete(k);
  for(const x of result.noRoom||[])noRoom.set(x.fingerprint,{name:x.name,until:Date.now()+NO_ROOM_MS});
  moved+=result.moved;picked+=result.picked;remaining=result.remaining;batches++;
  update({stage:'batch complete',carried:0,sourceRemaining:remaining});
  cancel.check();
  if(result.ignored){blocked=true;ignored=true;break;}
  if(!result.picked&&unpackOn&&i<max-1){const u=await unpackStep(bot,drop,update);moved+=u.moved;unpacked+=u.boxes;if(!u.ok)unpackOn=false;if(u.boxes)continue;}
  if(result.returned||result.full){blocked=true;break;}
  if(result.recoveredInventory)continue;
  if(!result.picked)break;
  // After unloading, reopen once to see whether more items arrived while away.
 }
 const partial=blocked||remaining>0;
 const waiting=[...noRoom.values()].filter(v=>Date.now()<=v.until).map(v=>v.name);
 const message=`${label(drop)}: ${moved} items sorted in ${batches} batch(es)${unpacked?`, ${unpacked} shulker box(es) unpacked`:''}${waiting.length?`; no Storage chest has room for ${waiting.slice(0,8).join(', ')}${waiting.length>8?` and ${waiting.length-8} more`:''}, so they stay in the Drop-Off chest (add a chest or free some space, then press Sort storage chests)`:''}${ignored?'; the server kept ignoring the bot\'s clicks in this chest (nothing was lost). Is it locked, protected or claimed for another player?':partial?'; items remain or no inventory space':''}`;
 log(partial?'warn':'info',message);return {chestId:drop.id,name:label(drop),moved,remaining,status:partial?'partial':'completed',message};
}
// Takes the chests that didn't open a moment ago off the list, unless there are no others. -> what it took off
function restless(drops){const shut=require('../storage/shut-chests'),left=drops.filter(c=>shut.resting(c));if(!left.length||left.length===drops.length)return [];drops.splice(0,drops.length,...drops.filter(c=>!left.includes(c)));return left;}
async function sortAllDropoffs(payload,task,report=()=>{}){
 const bot=require('../host/connection').getBot();assertOnline(bot);const selected=Array.isArray(payload?.chestIds)?new Set(payload.chestIds.map(Number)):null;const drops=active('dropoff').filter(c=>!selected||selected.has(c.id));if(!drops.length)throw Error('No enabled Drop-Off chests above minimum Y');
 // 1.29.16: one that didn't open a moment ago is left alone for a few minutes, as long as there are others.
 const left=selected?[]:restless(drops);if(!active('storage').length)throw Error('No enabled Storage chests above minimum Y');
 const results=[];let moved=0;const total=drops.length;
 while(drops.length){
  // Several storage bots (1.24.0): a Drop-Off chest no other bot is in comes first, then the nearest.
  const inUse=c=>{try{return require('../storage/leases').heldByOther(bot,require('../bot/chest-access').leaseKey(bot,c))?1:0;}catch{return 0;}};
  assertOnline(bot);drops.sort((a,b)=>inUse(a)-inUse(b)||nearest(bot.entity.position,a,b));const drop=drops.shift();
  const update=p=>report({phase:'sort_all',done:results.length,total,moved:moved+(p.moved||0),current:label(drop),currentMoved:p.moved,stage:p.stage,carried:p.carried,picked:p.picked,item:p.item,target:p.target,sourceRemaining:p.sourceRemaining});
  if(results.length)await require('./food-chest').between(require('../host/tasks'),p=>update({stage:p.stage||'filling the Food chest'}));
  update({});try{const r=await sortDropoff({dropoffChestId:drop.id},task,update);results.push(r);moved+=r.moved;}catch(e){if(e instanceof cancel.CancelledError)throw e;if(hold()||bot.currentWindow||bot.inventory?.selectedItem||require('../host/connection').getBot()!==bot)throw Error(`Sorting stopped after ${results.length}/${total} Drop-Off chests; ${e.message}`);results.push({chestId:drop.id,name:label(drop),status:'failed',error:e.message});log('warn',`Could not sort ${label(drop)}`,{error:e.message});}
  report({phase:'sort_all',done:results.length,total,moved,failed:results.filter(r=>r.status==='failed').length});
 }
 const failed=results.filter(r=>r.status==='failed').length,partial=results.filter(r=>r.status==='partial').length;
 const message=`Drop-Off pass: ${results.length} chests attempted; ${moved} items moved; ${partial} partial, ${failed} failed${left.length?`; left alone for now, as it didn't open: ${left.map(label).join(', ')}`:''}${partial?`. ${results.filter(r=>r.status==='partial').map(r=>r.message).join(' | ')}`:''}`;
 log(failed||partial?'warn':'info',message);if(failed===results.length)throw Error(message+': '+results.map(r=>r.name+': '+r.error).join('; '));return {results,moved,failed,partial,message};
}
async function monitorDropoffs(payload,task,report=()=>{}){
 const bot=require('../host/connection').getBot();const drops=active('dropoff');restless(drops);let done=0,failed=0;const nonempty=[];
 while(drops.length){cancel.check();await require('./food').checkpoint(bot);drops.sort((a,b)=>nearest(bot.entity.position,a,b));const c=drops.shift();try{const r=await scanOne(c);if(r.role==='dropoff'&&r.items>0)nonempty.push(c.id);}catch(e){if(e instanceof cancel.CancelledError)throw e;failed++;log('warn',`Drop-Off monitor failed: ${label(c)}`,{error:e.message});}done++;report({phase:'inventory',done,total:done+drops.length,scanned:done-failed,failed,current:label(c)});}
 return {nonempty,message:`Refreshed ${done-failed} Drop-Off chest(s); ${failed} failed`};
}
module.exports={waitingForRoom,unpackFailedRecently,clearNoRoom,sortDropoff,sortAllDropoffs,monitorDropoffs};
