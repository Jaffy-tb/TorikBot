const holds=require('../storage/holds');
const db=require('../host/database');
const registry=require('../storage/chest-registry');
const placement=require('../storage/placement');
const {describeItem}=require('../storage/item-identity');
const {fp,moveSlots,playerSlots,playerCount,depositCargo,snapshot,invalidate,withWindow,capacity,compatibleTargets,assertWindow,recentChests}=require('../storage/transfer');
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const {dropBatchWaitMs}=require('../config/settings');
const ignoredPause=()=>3*(require('../config/settings').transferClickDelayMs??350);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const hold=()=>holds.get();
const label=c=>c.detected_name||c.name;
function assertOnline(bot){if(!bot?.entity||require('../host/connection').getBot()!==bot)throw Error('Bot disconnected during batch');}
function signature(w){return JSON.stringify(w.containerItems().map(i=>[i.slot,fp(i),i.count]));}
function persist(journal,phase,extra={}){if(extra.destination)journal.destination=extra.destination;holds.set(JSON.stringify({...journal,phase,...extra}));}
function verify(bot,w,journal){assertOnline(bot);assertWindow(bot,w);if(w.selectedItem)throw Error('Cursor holds an item; reconcile before continuing');require('../storage/transfer').absorbExtra(w,journal.cargo);for(const e of journal.cargo){if(playerCount(w,e.fingerprint)!==e.baseline+e.count)throw Error(`Carried quantity mismatch for ${e.displayName}; expected ${e.baseline+e.count}, observed ${playerCount(w,e.fingerprint)}`);}}
function verifiedSnapshot(chest,w,journal){db.transaction(()=>{snapshot(chest,w);persist(journal,'verified');})();}
// No other operation may touch the bot inventory until this batch is deposited or returned.
// opts: pick(item)->bool limits what is collected; sourceRole is the role the source must
// still have to take cargo back; waitMs is the idle window for new deposits;
// consolidateFrom limits targets to chests holding at least as much of a type.
async function runBatch(bot,source,report=()=>{},opts={}){
 const sourceRole=opts.sourceRole||'dropoff', speedNow=require('../config/speed').profile(), waitMs=opts.waitMs??speedNow.batchWaitMs, pick=opts.pick||(()=>true);
 cancel.check();await require('./food').checkpoint(bot);cancel.check();if(hold())throw Error('Transfer recovery required');
 return cancel.critical(async()=>{
  const journal={kind:'sort_batch',source:source.id,affected:[source.id,...recentChests(bot)],cargo:[],confirmedMoved:0,confirmedReturned:0,startedAt:Date.now()};let picked=0,moved=0,returned=0,lastSourceCount=0,collectionReason='idle timer';
  const cargoCount=()=>journal.cargo.reduce((n,e)=>n+e.count,0);
  const classic=require('../config/click-mode').classic();
  // A pickup interrupted by a stuck cursor: the chest is closed (the server puts the
  // cursor item into the bot) and opened again. Credit what arrived as cargo.
  let pending=null;
  const creditPending=w=>{if(!pending)return;const p=pending;pending=null;if(w.selectedItem)return;
   const e=journal.cargo.find(x=>x.fingerprint===p.f);if(!e)return;
   const byName=playerSlots(w).reduce((n,s)=>n+(w.slots[s]?.name===p.name?w.slots[s].count:0),0);
   const got=Math.min(p.max,Math.max(playerCount(w,p.f)-p.before,byName-p.beforeName));
   if(got>0){e.count+=got;picked+=got;log('info',`Counted ${got} ${p.name} that came back from the cursor as picked up`);}};
  // Several storage bots (1.24.0): stop waiting for more items as soon as another bot wants this chest.
  const leases=require('../storage/leases'),sourceKey=require('../bot/chest-access').leaseKey(bot,source);
  await withWindow(bot,source,async w=>{
   creditPending(w);snapshot(source,w);let sig=signature(w),lastPick=Date.now(),replans=0,ignoredClicks=0;
   // 1.28.4: in fast mode the full wait only counts while somebody else has this chest open. The chest is
   // looked into again after every trip, and closing it tells the storage bots (dropoff-watch.js).
   const idleFor=()=>opts.waitMs!=null||require('../storage/transfer').othersUsing(w)>0?waitMs:picked?speedNow.batchQuickMs:speedNow.batchEmptyMs;
   let lastReplan='';const pace=require('../config/speed').profile().clickDelayMs;
   while(true){
    if(!classic&&(picked||replans))await wait(pace);
    assertOnline(bot);
    if(!classic&&w.selectedItem){await require('../storage/transfer').syncWindow(bot,w);if(w.selectedItem)await require('../storage/transfer').putAwayCursor(bot,w,'on the cursor between pickups');}
    verify(bot,w,journal);
    const nowSig=signature(w);if(nowSig!==sig){snapshot(source,w);sig=nowSig;}
    const slots=require('../bot/safe-hand').pickupSlots(bot,w), items=w.containerItems();lastSourceCount=items.reduce((n,i)=>n+i.count,0);
    const free=slots.filter(s=>!w.slots[s]).length;
    if(cancel.requested()){collectionReason='cancel requested';break;}
    // A full set of slots is an immediate unload trigger, even if a stack
    // could theoretically merge. Never sit in a full inventory waiting for input.
    // Keep taking until the bot can't hold any more of what is in the chest (no free slot
    // and no part-filled stack to top up), or the chest is empty.
    // With no free slot, only take a dump stack that fits completely into part-filled
    // stacks: taking a few items and putting the rest back looks like swapping items around.
    // Classic (pre-1.8.1): a full set of slots ends collection right away.
    if(classic&&!free){collectionReason='inventory full';break;}
    const i=items.find(i=>i.count>0&&pick(i)&&(free?capacity(w,slots,fp(i),i)>0:capacity(w,slots,fp(i),i)>=i.count));
    if(!i&&!free){collectionReason='inventory full';break;}
    if(!i){const deadline=lastPick+idleFor();if(Date.now()>=deadline||leases.wanted(bot,sourceKey)){if(Date.now()<deadline)collectionReason='another storage bot is waiting for this chest';break;}report({stage:'waiting for deposits',carried:cargoCount(),picked,moved,sourceRemaining:lastSourceCount,freeSlots:free});await wait(Math.min(250,Math.max(1,deadline-Date.now())));continue;}
    if(require('../config/speed').profile().shiftBatch){
     // Fast: shift-click every dump stack that fits completely, then check once with the server.
     const freeSlots=slots.filter(s=>!w.slots[s]);let freeLeft=freeSlots.length;const partial=new Map();
     for(const s of slots){const x=w.slots[s];if(x){const k=fp(x);partial.set(k,(partial.get(k)||0)+Math.max(0,require('../storage/stack-size').stackSize(x)-x.count));}}
     const plan=[];
     for(const it of items){
      if(!(it.count>0&&pick(it))||plan.length>=12)continue;const k=fp(it),lim=require('../storage/stack-size').stackSize(it)||64;
      const pr=partial.get(k)||0,rest=Math.max(0,it.count-pr),needSlots=Math.ceil(rest/lim);
      if(needSlots>freeLeft)continue;
      freeLeft-=needSlots;partial.set(k,Math.max(0,pr-it.count)+(needSlots*lim-rest));plan.push(it);
     }
     if(!plan.length&&!free){collectionReason='inventory full';break;}
     if(plan.length){
      const names=new Set(plan.map(x=>x.name)),fps=[...new Set(plan.map(x=>fp(x)))];
      for(const it of plan){const k=fp(it);if(!journal.cargo.find(x=>x.fingerprint===k))journal.cargo.push({...describeItem(it,bot.registry),count:0,baseline:playerCount(w,k)});}
      const beforeF=new Map(fps.map(k=>[k,playerCount(w,k)])),byN=n=>playerSlots(w).reduce((a,s)=>a+(w.slots[s]?.name===n?w.slots[s].count:0),0),inDump=n=>w.containerItems().filter(x=>x.name===n).reduce((a,x)=>a+x.count,0);
      const beforeN=new Map([...names].map(n=>[n,{bot:byN(n),dump:inDump(n)}]));
      journal.affected=[...new Set([...journal.affected,...recentChests(bot)])];persist(journal,'pending',{operation:'pickup',fingerprints:fps});invalidate(source);
      await require('../storage/transfer').shiftMany(bot,w,plan.map(x=>x.slot));
      let got=0;
      for(const k of fps){const g=playerCount(w,k)-beforeF.get(k);if(g>0){journal.cargo.find(x=>x.fingerprint===k).count+=g;got+=g;}}
      for(const n of names){const b=beforeN.get(n),gain=byN(n)-b.bot,loss=b.dump-inDump(n);
       if(loss>gain){const err=Error(`${loss-gain} ${n} left the Drop-Off chest but did not reach the bot's inventory. Stopped so nothing else is lost.`);err.code='PICKUP_VANISHED';throw err;}}
      if(!got){replans++;ignoredClicks++;require('../config/speed').report('click-ignored','shift-click batch');lastReplan='server did not apply the shift-clicks';verifiedSnapshot(source,w,journal);sig=signature(w);if(replans>=5){collectionReason='server is ignoring clicks in this chest';break;}await wait(ignoredPause());continue;}
      replans=0;picked+=got;verify(bot,w,journal);verifiedSnapshot(source,w,journal);sig=signature(w);lastPick=Date.now();
      report({stage:'collecting',carried:cargoCount(),picked,moved,sourceRemaining:w.containerItems().reduce((a,b)=>a+b.count,0)});
      continue;
     }
    }
    const f=fp(i),n=Math.min(i.count,capacity(w,slots,fp(i),i));let e=journal.cargo.find(x=>x.fingerprint===f);
    if(!e){e={...describeItem(i,bot.registry),count:0,baseline:playerCount(w,f)};journal.cargo.push(e);}
    // Source totals can change when a player deposits concurrently. Verify our own inventory delta instead.
    const before=playerCount(w,f);journal.affected=[...new Set([...journal.affected,...recentChests(bot)])];persist(journal,'pending',{operation:'pickup',fingerprint:f,amount:n});invalidate(source);
    let took=0;pending={f,name:i.name,max:i.count,before,beforeName:playerSlots(w).reduce((n,s)=>n+(w.slots[s]?.name===i.name?w.slots[s].count:0),0)};
    try{if(classic){await moveSlots(bot,w,i.slot,compatibleTargets(w,slots,f,i),n,f,{livePickup:true});const got=playerCount(w,f)-before;if(got<n||w.selectedItem)throw Error('Pickup verification failed; inspect source and bot inventory');if(got>n)e.baseline+=got-n;took=n;}else took=await require('../storage/transfer').shiftPickup(bot,w,i.slot);pending=null;}
    catch(err){
     // REPLAN (1.29.22): a click after the pickup went differently, and what was in hand is in the bot now: count it.
     const inBot=err.code==='REPLAN';if(!inBot&&err.code!=='DUMP_REPLAN')throw err;if(!inBot)pending=null;lastReplan=err.message;
     await require('../storage/transfer').syncWindow(bot,w);if(!classic&&w.selectedItem)await require('../storage/transfer').putAwayCursor(bot,w,'after a pickup the server handled differently');creditPending(w);verify(bot,w,journal);verifiedSnapshot(source,w,journal);sig=signature(w);
     if(err.ignored)ignoredClicks++;
     if(++replans>=(ignoredClicks>=replans?5:15)){collectionReason=ignoredClicks>=replans?'server is ignoring clicks in this chest':'Dump actively changing; unloading verified cargo';break;}
     if(err.ignored)await wait(ignoredPause());
     continue;
    }
    replans=0;
    if(w.selectedItem||took<=0)throw Error('Pickup verification failed; inspect source and bot inventory');
    e.count+=took;picked+=took;verify(bot,w,journal);verifiedSnapshot(source,w,journal);sig=signature(w);
    lastPick=Date.now();
    report({stage:'collecting',carried:cargoCount(),picked,moved,sourceRemaining:w.containerItems().reduce((a,b)=>a+b.count,0)});
   }
   // Final live source observation includes items deposited while the bot was collecting.
   snapshot(source,w);lastSourceCount=w.containerItems().reduce((n,i)=>n+i.count,0);
   if(!picked&&lastSourceCount){
    const s=require('../bot/safe-hand').pickupSlots(bot,w),its=w.containerItems(),fr=s.filter(x=>!w.slots[x]).length;
    log('warn',`${label(source)}: picked up nothing (${collectionReason}). ${lastSourceCount} items in it, ${fr} free bot slots, ${its.filter(i=>pick(i)).length}/${its.length} stacks allowed${replans?`, ${replans} replans, last: ${lastReplan}`:''}`);
   }
  });
  if(cancel.requested()){
   // Every completed pickup has a verified snapshot and an empty cursor.
   holds.clear();
   throw new cancel.CancelledError();
  }
  if(!picked){
   // A replan can create a verified zero-cargo journal. There is no outstanding transfer.
   holds.clear();
   if(collectionReason==='inventory full'){
    const cleanup=await require('./self-sort').sortOwnInventory(bot,p=>report({...p,stage:'emptying bot inventory: '+p.stage}));
    if(cleanup.remaining||!cleanup.moved)throw Error('Bot inventory is full and could not be cleared: '+cleanup.message);
    return {picked,moved,returned,remaining:lastSourceCount,full:false,recoveredInventory:true};
   }
   return {picked,moved,returned,remaining:lastSourceCount,full:lastSourceCount>0,ignored:collectionReason==='server is ignoring clicks in this chest'};
  }
  log('info',`Batch collection finished: ${collectionReason}; unloading ${cargoCount()} items from ${label(source)}`);
  report({stage:'unloading batch: '+collectionReason,carried:cargoCount(),picked,moved,sourceRemaining:lastSourceCount});
  // Destinations come from what the bot remembers: the item type's home chest, other
  // chests with that type, then an empty chest claimed for it. One visit per chest.
  // Pick up items from an open Storage chest that opts.swap says belong elsewhere.
  const unreachableIds=new Set();const returnedItems=[];
  async function swapOut(w,dest){
   let took=0;const slots=require('../bot/safe-hand').pickupSlots(bot,w);
   for(const i of w.containerItems()){
    if(cancel.requested())break;
    if(!opts.swap(dest.id,i))continue;
    if(!slots.some(s=>!w.slots[s]))break;
    const f=fp(i),n=Math.min(i.count,capacity(w,slots,f,i));if(!n)continue;
    let e=journal.cargo.find(x=>x.fingerprint===f);
    if(!e){e={...describeItem(i,bot.registry),count:0,baseline:playerCount(w,f)};journal.cargo.push(e);}
    const before=playerCount(w,f);journal.affected=[...new Set([...journal.affected,...recentChests(bot),dest.id])];persist(journal,'pending',{operation:'pickup',destination:dest.id,fingerprint:f,amount:n});invalidate(dest);
    let got=0;pending={f,name:i.name,max:i.count,before,beforeName:playerSlots(w).reduce((n,s)=>n+(w.slots[s]?.name===i.name?w.slots[s].count:0),0)};
    try{if(classic){await moveSlots(bot,w,i.slot,compatibleTargets(w,slots,f,i),n,f,{livePickup:true});const g=playerCount(w,f)-before;if(g<n||w.selectedItem)throw Error('Swap pickup verification failed; inspect the chest and bot inventory');if(g>n)e.baseline+=g-n;got=n;}else got=await require('../storage/transfer').shiftPickup(bot,w,i.slot);pending=null;}
    catch(err){const inBot=err.code==='REPLAN';if(!inBot&&err.code!=='DUMP_REPLAN')throw err;if(!inBot)pending=null;await require('../storage/transfer').syncWindow(bot,w);if(!classic&&w.selectedItem)await require('../storage/transfer').putAwayCursor(bot,w,'after a pickup the server handled differently');creditPending(w);verify(bot,w,journal);verifiedSnapshot(dest,w,journal);break;}
    if(got<=0||w.selectedItem)throw Error('Swap pickup verification failed; inspect the chest and bot inventory');
    e.count+=got;picked+=got;took+=got;verify(bot,w,journal);verifiedSnapshot(dest,w,journal);
    report({stage:'making room',carried:cargoCount(),picked,moved,target:label(dest),item:e.displayName});
   }
   if(took)log('info',`Took ${took} misplaced items out of ${label(dest)} to make room`);
   return took;
  }
  // 1.27.0 (TorikNet: "couldn't reach dumpchest"): the other storage bot's packing box had boxed
  // this bot in for half a minute, and it gave up on every chest one after another, the Drop-Off
  // chest last. Now a visit that fails without the bot moving waits while another bot's packing box
  // stands within 4 blocks (up to 2 minutes at a time, 3 minutes a batch), then tries again; and after
  // 4 such failures in a row the bot waits 5 s once before trying again (up to 6 times a batch).
  let stuckRuns=0,stuckWaits=0,boxWaitMs=0;
  let noHand=0;   // chests in a row the bot couldn't open for want of a safe hand
  const here=()=>{const p=bot.entity?.position;return p&&Number.isFinite(p.x)?{x:p.x,y:p.y,z:p.z}:null;};
  async function unload(dest,returning=false,only=null){
   for(let tries=0;;tries++){
    const from=here();
    const r=await unloadOnce(dest,returning,only);
    if(r!=='unreachable'){if(r==='visited')stuckRuns=0;return r;}
    const now=here(),still=!!from&&!!now&&Math.hypot(now.x-from.x,now.y-from.y,now.z-from.z)<1;
    if(!still||cancel.requested()){stuckRuns=0;return r;}
    if(tries<2&&await waitForBoxes()){if(cancel.requested())return r;unreachableIds.delete(dest.id);continue;}
    if(++stuckRuns>=4&&stuckWaits<6&&tries<3){
     stuckWaits++;stuckRuns=0;log('warn',`The bot could not walk to 4 chests in a row and has not moved; waiting 5 s in case something is in its way`);
     report({stage:'waiting for the way to clear',carried:cargoCount(),picked,moved});
     for(let k=0;k<10&&!cancel.requested();k++)await wait(500);if(cancel.requested())return r;unreachableIds.delete(dest.id);continue;
    }
    return r;
   }
  }
  async function waitForBoxes(){
   const near=()=>{try{return require('./shulker-unpack').otherBoxesNear(bot,4);}catch{return [];}};
   if(boxWaitMs>=180000||!near().length)return false;
   log('warn',"Another storage bot's packing box is in the way (within 4 blocks); waiting for it to be picked up before trying again");
   report({stage:"waiting for another storage bot's packing box to be picked up",carried:cargoCount(),picked,moved});
   const start=Date.now(),until=start+Math.min(120000,180000-boxWaitMs);
   while(near().length&&Date.now()<until&&!cancel.requested())await wait(500);
   boxWaitMs+=Date.now()-start;return true;
  }
  async function unloadOnce(dest,returning=false,only=null){
   const wanted=returning?sourceRole:'storage';
   let opened=false;
   // Refresh role before walking, and again after reading the actual title.
   const current=registry.list().find(c=>c.id===dest.id);
   if(!current?.enabled||current.role!==wanted)return 'skipped';
   report({stage:returning?'returning cargo':'walking to Storage',carried:cargoCount(),picked,moved,target:label(current)});
   log('info',`Batch ${returning?'returning to Dump':'unloading at Storage'}: ${label(current)}`,{chestId:current.id,carried:cargoCount()});
   try{await withWindow(bot,current,async w=>{
    opened=true;noHand=0;creditPending(w);verify(bot,w,journal);
    const updated=snapshot(current,w,{allowRoleChange:true});
    if(updated.role!==wanted||updated.enabled===0){log('warn',`Skipping ${label(updated)}: no longer an eligible ${returning?'Drop-Off':'Storage'} chest`);return;}
    dest=updated;
    report({stage:returning?'returning':'depositing',carried:cargoCount(),picked,moved,target:label(dest)});
    const beforeUnload=cargoCount();const wasEmpty=!w.containerItems().length;const areas=require('../storage/box-areas');let boxRefused=false;
    const depositHere=async()=>{for(const e of journal.cargo){
     if(cancel.requested())break;
     if(!e.count||(only&&!only.has(e.fingerprint)))continue;
     const isBox=areas.isBox(e.name);if(isBox&&boxRefused)continue;
     const item=playerSlots(w).map(s=>w.slots[s]).find(i=>fp(i)===e.fingerprint);
     if(!item||!capacity(w,Array.from({length:w.inventoryStart},(_,i)=>i),e.fingerprint,item))continue;
     journal.affected=[...new Set([...journal.affected,...recentChests(bot),dest.id])];persist(journal,'pending',{operation:returning?'return':'deposit',destination:dest.id,fingerprint:e.fingerprint,amount:e.count});invalidate(dest);
     const n=await depositCargo(bot,w,e.fingerprint,e.count,e.baseline,returning,true,e);
     e.count-=n;verify(bot,w,journal);
     // 1.28.4: the server kept a shulker box out of a chest with room: too many of them in this area.
     const refusedBox=isBox&&!returning&&e.count>0&&!cancel.requested()&&capacity(w,Array.from({length:w.inventoryStart},(_,i)=>i),e.fingerprint,item)>0;
     if(returning){returned+=n;if(n>0&&!returnedItems.some(x=>x.fingerprint===e.fingerprint))returnedItems.push({fingerprint:e.fingerprint,name:e.displayName||e.name});}else{moved+=n;if(n>0){placement.rememberHome(e.name,dest.id);if(wasEmpty&&placement.labelChest(dest.id,e.name))log('info',`Labeled ${label(dest)} for ${require('../storage/categories').category(e.name)}`);}}
     journal.confirmedMoved=moved;journal.confirmedReturned=returned;verifiedSnapshot(dest,w,journal);
     if(refusedBox){boxRefused=true;areas.refused(dest);}else if(isBox&&!returning&&n>0)areas.accepted(dest);
     report({stage:returning?'returning':'depositing',carried:cargoCount(),picked,moved,target:label(dest),item:e.displayName});
    }};
    await depositHere();
    // Sorting existing chests: take out what doesn't belong here (making room), then
    // deposit again. The items taken out become cargo for their own chests.
    if(!returning&&opts.swap&&!cancel.requested()&&(only?[...only]:[]).some(f=>journal.cargo.find(e=>e.fingerprint===f)?.count>0)){
     if(await swapOut(w,dest))await depositHere();
    }
    if(cargoCount()===beforeUnload&&!boxRefused)log('info',`No compatible space in ${label(dest)}; trying another chest`);
   });}catch(e){if(e instanceof cancel.CancelledError)throw e;if(opened||bot.currentWindow||!bot.entity||require('../host/connection').getBot()!==bot)throw e;
    // The same at every chest: end the batch (recovery takes over) instead of walking to all of them.
    if(e.code==='NO_SAFE_HAND'&&++noHand>=3)throw e;
    log('warn',`Could not reach ${label(dest)} during batch`,{error:e.message});unreachableIds.add(dest.id);return 'unreachable';}
   return 'visited';
  }
  // Empty chests another storage bot is filling are planned only for that bot's item group.
  const shareChests={claimed:()=>leases.claimedByOthers(bot),claim:(id,group)=>leases.claim(bot,id,group)};
  const route=placement.router({exclude:[source.id,...(opts.exclude||[])],consolidateFrom:opts.consolidateFrom||null,...(opts.load?{load:opts.load}:{}),...shareChests});
  const want=()=>journal.cargo.map(e=>({fingerprint:e.fingerprint,name:e.name,count:e.count}));
  for(let visits=0;cargoCount()&&!cancel.requested()&&visits<200;visits++){
   assertOnline(bot);const step=route.next(want(),bot.entity.position);if(!step)break;
   const r=await unload(step.chest,false,new Set(step.fingerprints));
   if(r==='visited')route.done(step,want());else route.unreachable(step.chest.id,want());
  }
  if(cancel.requested()){holds.clear();throw new cancel.CancelledError();}
  if(cargoCount()){
   const left=journal.cargo.filter(e=>e.count>0);const cats=require('../storage/categories');
   log('warn',`No Storage chest took ${left.map(e=>`${e.count} ${e.displayName||e.name} [group ${cats.category(e.name)}]`).join(', ')}; returning them to ${label(source)}. Free chests, chests labeled for these groups, or chests with free slots are needed.`);
  }
  if(cargoCount())await unload(source,true);
  // Sorting existing chests: whatever still has no place goes into any chest with room.
  if(cargoCount()&&opts.consolidateFrom&&!cancel.requested()){
   const any=placement.router({exclude:[source.id,...(opts.exclude||[])],...(opts.load?{load:()=>({...opts.load(),layout:null})}:{}),...shareChests});
   for(let visits=0;cargoCount()&&!cancel.requested()&&visits<50;visits++){
    assertOnline(bot);const step=any.next(want(),bot.entity.position);if(!step)break;
    const r=await unload(step.chest,false,new Set(step.fingerprints));
    if(r==='visited')any.done(step,want());else any.unreachable(step.chest.id,want());
   }
  }
  if(cancel.requested()){holds.clear();throw new cancel.CancelledError();}
  if(cargoCount())throw Error(`${cargoCount()} carried items could not fit in Storage or return to ${label(source)}; recovery required`);
  holds.clear();
  return {picked,moved,returned,remaining:lastSourceCount+returned,full:false,unreachable:[...unreachableIds],noRoom:returnedItems};
 }).catch(e=>{
  // Even a previously verified batch must not be counted as live cargo after a failed verification/disconnect.
  const raw=hold();if(raw){try{const j=JSON.parse(raw.value);if(e instanceof cancel.CancelledError&&j.phase==='verified'&&!bot.currentWindow&&!bot.inventory?.selectedItem){holds.clear();throw e;}if(j.kind==='sort_batch'){j.phase='unknown';j.error=e.message;holds.update(JSON.stringify(j));}}catch{}}
  throw e;
 }).finally(()=>require('../storage/leases').dropClaims(bot));
}
module.exports={runBatch};
