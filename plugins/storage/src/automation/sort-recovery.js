// Reconcile sorting only: delivery and food transactions have different ownership rules.
const holds=require('../storage/holds');
const db=require('../host/database');
const registry=require('../storage/chest-registry');
const {fp,playerSlots,playerCount,withWindow,snapshot,syncWindow,settleRecoveryWindow,recentChests,invalidate}=require('../storage/transfer');
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const hold=()=>{const raw=holds.get();try{return raw?JSON.parse(raw.value):null;}catch{return null;}};
function markAttempted(){const j=hold();if(j){j.autoRecoveryAttempted=true;holds.update(JSON.stringify(j));}}
// A hold left by a restart (any kind) is cleaned up automatically, up to 3 tries (storage 1.23.0).
const RESTART_TRIES=3,RETRY_AFTER_MS=10*60*1000;
// After 3 failed clean-ups it tries again 10 minutes after the last one (storage 1.24.2).
const restartHold=(j=hold())=>!!j?.restarted&&((j.restartAttempts||0)<RESTART_TRIES||(!!j.lastAttemptAt&&Date.now()-j.lastAttemptAt>=RETRY_AFTER_MS));
function canAutoRecover(){const j=hold();if(j?.restarted)return restartHold(j);return j?.kind==='sort_batch'&&!j.autoRecoveryAttempted;}
// At startup: a transfer that was going on when TorikBot stopped can't be trusted as written.
function markRestarted(){
 const j=hold();if(!j)return false;
 if(j.kind==='sort_batch')j.phase='unknown';
 j.restarted=true;j.restartAttempts=0;
 holds.update(JSON.stringify(j));return true;
}
// Storage 1.24.2 (the owner: item requests kept failing with "Transfer recovery required"): a hold
// still there while its bot starts a new task (or sits idle) is left over from a transfer that
// failed. Nothing is mid-transfer any more, so it gets the same automatic clean-up as one left by
// a restart, instead of refusing every request until someone clears it by hand. A sorting hold
// gets one strict reconcile first (the regular automatic recovery).
function leftover(j=hold()){return !!j&&!j.restarted&&(j.kind!=='sort_batch'||!!j.autoRecoveryAttempted);}
function markLeftover(){
 const j=hold();if(!j||j.restarted)return false;
 if(j.kind==='sort_batch')j.phase='unknown';
 j.restarted=true;j.leftover=true;j.restartAttempts=0;
 holds.update(JSON.stringify(j));
 log('info',`A ${({sort_batch:'sorting',delivery_batch:'delivery',food_restock:'food restock'})[j.kind]||j.kind||'transfer'} transfer left over from an earlier failure is cleaned up automatically before the next task`);
 return true;
}
// Clean up after a restart in the middle of a transfer (sorting, delivery, food restock): look in
// every chest the transfer touched so the index shows what really is in them now, count what a
// delivery had already put in its Bring-To chest, and clear the hold. What the bot still carries
// is stored by the normal inventory sort afterwards (recoverAndUnload), and a delivery task picks
// up again from the count. Unlike reconcile() a shortfall is logged, not a stop: Minecraft put any
// cursor item back into the inventory (or dropped it) when the bot left.
async function afterRestart(bot,report=()=>{}){
 const j=hold();if(!j?.restarted)return null;
 if((j.restartAttempts||0)>=RESTART_TRIES)j.restartAttempts=RESTART_TRIES-1;   // a retry after the 10-minute wait
 j.restartAttempts=(j.restartAttempts||0)+1;j.lastAttemptAt=Date.now();holds.update(JSON.stringify(j));
 const connection=require('../host/connection');
 if(!bot?.entity||connection.getBot()!==bot)throw Error('Bot must be online for recovery');
 if(bot.currentWindow||bot.inventory?.selectedItem){
  try{await settleRecoveryWindow(bot);}
  catch(e){
   if(e instanceof cancel.CancelledError||cancel.requested())throw new cancel.CancelledError();
   if(typeof connection.resetSession!=='function')throw e;
   const old=bot;connection.resetSession(old,'Restart recovery: '+e.message);bot=await waitForFreshSession(connection,old,report);
  }
 }
 // A shulker box put down before the restart: go back, empty it and pick it up.
 try{await require('./shulker-unpack').resume(bot,report);}catch(e){if(e instanceof cancel.CancelledError)throw e;log('warn','Could not finish a shulker box left from before the restart',{error:e.message});}
 const ids=[...new Set([j.source,j.destination,...(j.affected||[])].filter(Number.isInteger))];
 const seen=new Map(),missed=[];let done=0;
 for(const id of ids){
  cancel.check();const chest=registry.list().find(c=>c.id===id);if(!chest)continue;
  report({phase:'recovery',stage:'checking chests after the restart',current:chest.detected_name||chest.name,done,total:ids.length});
  try{await withWindow(bot,chest,async w=>{await syncWindow(bot,w);snapshot(chest,w,{allowRoleChange:true});seen.set(id,quantities(w.containerItems()));});done++;}
  catch(e){
   if(e instanceof cancel.CancelledError||cancel.requested())throw new cancel.CancelledError();
   if(bot.currentWindow||bot.inventory?.selectedItem||connection.getBot()!==bot)throw e;
   invalidate(chest);missed.push(chest.detected_name||chest.name);log('warn',`Restart recovery: could not look in ${chest.detected_name||chest.name}; it will be rescanned later`,{error:e.message});
  }
 }
 // How much of an interrupted delivery reached its Bring-To chest.
 let delivered=0;
 if(j.kind==='delivery_batch'){
  const per=Math.max(1,Number(j.per)||1);
  if(j.operation==='deposit'&&j.phase==='verified')delivered=(j.confirmedDelivered||j.amount||0)*per;
  else if(j.operation==='deposit'&&Number.isSafeInteger(j.destBefore)&&seen.has(j.destination))
   delivered=Math.max(0,Math.min(j.confirmedPicked||j.amount||0,(seen.get(j.destination).get(j.fingerprint)||0)-j.destBefore))*per;
  else if(j.operation==='deposit')log('warn','Restart recovery: could not check the Bring-To chest; counting the interrupted delivery trip as not delivered');
  if(delivered&&Number.isInteger(j.taskId)){
   const row=db.prepare('SELECT payload FROM tasks WHERE id=?').get(j.taskId);
   if(row){try{const p=JSON.parse(row.payload||'{}');p.alreadyDelivered=(Number(p.alreadyDelivered)||0)+delivered;db.prepare("UPDATE tasks SET payload=? WHERE id=? AND status IN ('queued','running')").run(JSON.stringify(p),j.taskId);}catch{}}
  }
 }
 holds.clear();
 const what={sort_batch:'sorting',delivery_batch:'delivery',food_restock:'food restock'}[j.kind]||j.kind||'transfer';
 const message=`Cleaned up the ${what} ${j.leftover?'left over from an earlier failure':'that was interrupted by the restart'}: checked ${done} chest(s)${missed.length?`, ${missed.length} to rescan later`:''}${j.kind==='delivery_batch'?`, ${delivered} item(s) had already reached the Bring-To chest`:''}`;
 log('info',message);
 return {checked:done,missed,delivered,taskId:Number.isInteger(j.taskId)?j.taskId:null,message};
}
// A kind that went down between two looks is lost, unless the same item turned up under
// a new identity (the server sent its data differently): that is logged, not an error.
function checkLost(before,after,beforeItems,afterItems){
 const {explainDrift}=require('../storage/item-identity');
 const nameOf=(list,f)=>list.find(i=>fp(i)===f);
 const gained=new Map();for(const [f,n] of after){const d=n-(before.get(f)||0);if(d>0)gained.set(f,d);}
 for(const [f,n] of before){
  let missing=n-(after.get(f)||0);if(missing<=0)continue;
  const old=nameOf(beforeItems,f);
  for(const [g,d] of gained){if(!missing)break;const now=nameOf(afterItems,g);if(!old||!now||now.name!==old.name)continue;const take=Math.min(d,missing);missing-=take;gained.set(g,d-take);
   log('warn',`${old.displayName||old.name}: same item, new identity between two looks (${explainDrift(old,now)}); counted as the same item`);}
  if(missing>0)throw Error(`Player inventory lost items between recovery observations: ${missing} ${old?.displayName||old?.name||f.slice(0,8)}`);
 }
}
function quantities(items){const q=new Map();for(const i of items){if(i){const f=fp(i);q.set(f,(q.get(f)||0)+i.count);}}return q;}
function equal(a,b){return a.size===b.size&&[...a].every(([f,n])=>b.get(f)===n);}
async function waitForFreshSession(connection,old,report=()=>{}){
 const until=Date.now()+75000;
 report({phase:'recovery',stage:'waiting for fresh Minecraft session',done:0,total:null});
 while(Date.now()<until){
  cancel.navigationCheck();const fresh=connection.getBot();const state=connection.getState();
  if(fresh&&fresh!==old&&state.status==='online'&&fresh.entity)return fresh;
  if(state.enabled===false)throw Error('Bot stopped during recovery; hold retained');
  await cancel.sleep(250);
 }
 throw Error('Reconnect timed out; sorting hold retained');
}
async function reconcile(bot,report=()=>{}){
 const j=hold();if(!j)return {message:'No sorting recovery required',checked:0};
 if(j.kind!=='sort_batch')throw Error('This hold is not a sorting operation; manual reconciliation is required');
 if(!Array.isArray(j.cargo)||!j.cargo.length||j.cargo.some(e=>!e.fingerprint||!Number.isSafeInteger(e.count)||e.count<0||!Number.isSafeInteger(e.baseline)||e.baseline<0))throw Error('Sorting recovery journal is incomplete; manual reconciliation required');
 if(!bot?.entity||require('../host/connection').getBot()!==bot)throw Error('Bot must be online for recovery');
 markAttempted();cancel.check();
 const connection=require('../host/connection');
 const previousIds=recentChests(bot).slice();let openId;
 try{openId=await settleRecoveryWindow(bot);}
 catch(e){
  if(e instanceof cancel.CancelledError||cancel.requested())throw new cancel.CancelledError();
  // Never guess at an unknown/custom cursor or replay an ambiguous click.
  // Minecraft resolves the cursor on disconnect; only a fresh scan can prove
  // where it went. One reconnect per recovery invocation.
  if(typeof connection.resetSession!=='function')throw e;
  const old=bot;log('warn','Cursor recovery requires a fresh session',{error:e.message});
  if(connection.getBot()===old)connection.resetSession(old,'Sorting recovery: '+e.message);
  bot=await waitForFreshSession(connection,old,report);
  if(bot.currentWindow||bot.inventory?.selectedItem)throw Error('Fresh session still has an occupied cursor; hold retained');
 }
 const ids=[...new Set([j.source,j.destination,...(j.affected||[]),openId,...previousIds,...recentChests(bot)].filter(Number.isInteger))];
 if(!ids.length)throw Error('Recovery journal has no known affected chests');
 let observedPlayer=null,observedItems=[];const observedChests=new Map();let done=0;
 for(const id of ids){
  cancel.check();const chest=registry.list().find(c=>c.id===id&&c.enabled);if(!chest)throw Error(`Recovery chest #${id} is no longer enabled or registered`);
  report({phase:'recovery',stage:'rechecking chest',current:chest.detected_name||chest.name,done,total:ids.length});
  await withWindow(bot,chest,async w=>{
   await syncWindow(bot,w);if(w.selectedItem)throw Error('Cursor unexpectedly occupied during recovery');
   const actual=quantities(playerSlots(w).map(s=>w.slots[s]));
   // Items can only be added between looks (the bot picks up dropped items while walking).
   // A kind that went down means something left the inventory: that needs a person.
   const items=playerSlots(w).map(s=>w.slots[s]).filter(Boolean);
   if(observedPlayer)checkLost(observedPlayer,actual,observedItems,items);
   observedPlayer=actual;observedItems=items;observedChests.set(id,quantities(w.containerItems()));
   snapshot(chest,w,{allowRoleChange:true});
  });
  done++;report({phase:'recovery',stage:'chest verified',current:chest.detected_name||chest.name,done,total:ids.length});
 }
 // Locate all outstanding exact variants across the affected containers and player.
 // A shortage is not proof of item loss (players may modify a Dump), so keep the hold.
 const found=[];
 for(const e of j.cargo||[]){
  const expected=(e.baseline||0)+(e.count||0)+(j.operation==='pickup'&&j.fingerprint===e.fingerprint?(j.amount||0):0);
  if(!expected)continue;
  const carried=observedPlayer?.get(e.fingerprint)||0;
  const locations=[...observedChests].map(([chestId,q])=>({chestId,count:q.get(e.fingerprint)||0})).filter(x=>x.count);
  const total=carried+locations.reduce((n,x)=>n+x.count,0);
  found.push({item:e.displayName,fingerprint:e.fingerprint,expected,carried,locations,total});
 }
 log('info','Sorting recovery: fresh item observations',{checked:ids,found});
 const short=found.filter(x=>x.total<x.expected);
 if(short.length){
  // 1.27.0: another bot (crafting, librarian) or a player took from these chests during the
  // transfer: that explains the shortfall, so the transfer is closed instead of held.
  const seen=require('../storage/others').since(Number(j.startedAt)||Date.now()-15*60*1000,ids);
  if(!seen.length)throw Error('Recovery could not locate all expected items in the affected chests and bot inventory; hold retained');
  log('warn',`Sorting recovery: ${short.map(x=>`${x.expected-x.total} ${x.item||'items'}`).join(', ')} not found in the affected chests or the bot, but ${[...new Set(seen.map(e=>e.by))].join(', ')} took from them during the transfer; closing it`);
 }
 cancel.check();if(bot.currentWindow||bot.inventory?.selectedItem)throw Error('Recovery cannot clear an open window or cursor');
 holds.clear();
 log('info','Sorting recovery verified; stale transfer plan discarded',{checked:ids});
 return {checked:done,found,message:`Reconciled ${done} affected chests and bot inventory`};
}
async function recoverAndUnload(bot,report=()=>{}){
 const result=hold()?.restarted?await afterRestart(bot,report):await reconcile(bot,report);cancel.check();
 const cleanup=await require('./self-sort').sortOwnInventory(require('../host/connection').getBot(),report);
 if(cleanup.remaining)throw Error(cleanup.message);
 return {...result,moved:cleanup.moved,message:result.message+`; ${cleanup.moved} carried items stored`};
}
module.exports={leftover,markLeftover,checkLost,waitForFreshSession,hold,markAttempted,canAutoRecover,restartHold,markRestarted,afterRestart,reconcile,recoverAndUnload};
