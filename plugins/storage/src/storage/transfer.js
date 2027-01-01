const holds=require('../storage/holds');
const {openChest}=require('../bot/chest-interaction');
const {describeItem}=require('./item-identity');
const index=require('./inventory-index');
const registry=require('./chest-registry');
const db=require('../host/database');
const settings=require('../config/settings');
const {log}=require('../host/logger');
const wait=ms=>ms>0?new Promise(r=>setTimeout(r,ms)):Promise.resolve();
const cancel=require('../host/cancellation');
const unsafeWindows=new WeakSet(),directLogged=new WeakSet();
const windowOrigins=new WeakMap(), recentByBot=new WeakMap(), pendingMoves=new WeakMap();
function recentChests(bot){return recentByBot.get(bot)||[];}
// --- What the server really holds (1.11.0 click audit) ---
// Since 1.21.2 the server reports a changed cursor with its own set_cursor_item packet,
// which Mineflayer ignores: the bot could keep believing the cursor holds (or doesn't
// hold) something. Track it here.
const trackedBots=new WeakSet(),sentHooks=new Set();
// Since 1.21.5 a click carries the bot's predicted slots and cursor as an OPTIONAL hashed
// stack, where an empty stack is "absent". Mineflayer sends an empty one as a present
// stack of 0 air instead. Send it the way the vanilla client does.
function emptyHashed(i){return !i||!(i.itemCount>0)||!i.itemId;}
function fixClickPacket(bot,params){
 let modern=false;try{modern=!!bot.registry?.version?.['>=']?.('1.21.5');}catch{}
 if(!modern)return params;
 return {...params,changedSlots:(params.changedSlots||[]).map(c=>emptyHashed(c.item)?{location:c.location,item:undefined}:c),cursorItem:emptyHashed(params.cursorItem)?undefined:params.cursorItem};
}
// A cursor item the server keeps reporting that closing the chest proved is not there
// (a newer server, reached through a version translation, reported the bot's held food
// stack as the cursor). It is hidden from every check and from the clicks' predictions.
const ghosts=new WeakMap();
function isGhost(bot,item){if(require('../config/click-mode').classic())return false;const g=ghosts.get(bot);return !!(item&&g&&g.some(x=>x.name===item.name&&x.count===item.count&&x.until>Date.now()));}
function addGhost(bot,item){const g=(ghosts.get(bot)||[]).filter(x=>x.until>Date.now()&&!(x.name===item.name&&x.count===item.count));g.push({name:item.name,count:item.count,until:Date.now()+3600000});ghosts.set(bot,g);}
function guardCursor(bot,w){
 if(require('../config/click-mode').classic())return;
 if(!w||typeof w!=='object'||guarded.has(w))return;guarded.add(w);
 let raw=w.selectedItem;
 try{Object.defineProperty(w,'selectedItem',{configurable:true,enumerable:true,get(){return isGhost(bot,raw)?null:raw;},set(v){raw=v;}});}catch{}
}
const guarded=new WeakSet();
// How many players have each chest open (block event 1 of a chest or shulker box): 1.27.0.
// Only chests the bot is opening are followed (markLid). In classic mode too since 1.29.21: it only
// listens, and without it a builder at the same chest looked like lost items to most storage bots.
const lidWatched=new WeakSet();
function watchLids(c){
 if(lidWatched.has(c))return;lidWatched.add(c);
 c.on('block_action',p=>{const l=p?.location;if(!l||Number(p.byte1)!==1)return;const r=lidCounts.get(c)?.get(`${l.x},${l.y},${l.z}`);if(!r)return;
  const n=Math.max(0,Number(p.byte2)||0);r.n=n;r.peak=Math.max(r.peak,n);});
}
function trackCursor(bot){
 // Classic mode installs nothing: Mineflayer handles every packet exactly as it ships.
 if(require('../config/click-mode').classic())return;
 if(bot?.inventory)guardCursor(bot,bot.inventory);
 const c=bot?._client;if(!c?.on||trackedBots.has(bot))return;trackedBots.add(bot);
 if(typeof c.write==='function'){answers().install(bot);const write=c.write.bind(c);c.write=(name,params,...rest)=>{if(name==='window_click'&&params){if(!require('../config/click-mode').classic())params=fixClickPacket(bot,params);for(const h of sentHooks)try{h({name,params,client:c});}catch{}}
  return write(name,params,...rest);};}
 let Item=null;try{Item=require('prismarine-item')(bot.registry||bot.version);}catch{}
 c.on('set_cursor_item',p=>{if(require('../config/click-mode').classic())return;
  const win=bot.currentWindow||bot.inventory;if(!win)return;const d=p?.contents;
  if(!d||!(d.itemCount>0)){win.selectedItem=null;return;}
  if(Item){try{win.selectedItem=Item.fromNotch(d);return;}catch{}}
 });
}
// Server packets can trail the full-state reply (corrections, cursor): wait until the
// connection has been quiet for a moment before reading the window.
function settlePackets(bot,quiet=80,max=600){
 const c=bot?._client;if(!c?.on||!c.removeListener)return Promise.resolve();
 return new Promise(res=>{const start=Date.now();let t;
  const done=()=>{clearTimeout(t);c.removeListener('packet',fn);res();};
  const arm=()=>{clearTimeout(t);t=setTimeout(done,Math.max(0,Math.min(quiet,max-(Date.now()-start))));};
  const fn=(d,m)=>{const n=m?.name;if(n==='set_slot'||n==='window_items'||n==='set_cursor_item'||n==='set_player_inventory')arm();};
  c.on('packet',fn);arm();});
}
// --- Proof that every click has been answered (1.27.0) ---
// TorikNet reports on 1.26.15 ("expected 11 bamboo, had 0"; stacks of 64 counted as missing at the
// Drop-Off chest and later found as extra): the bot sent up to 12 quick shift-clicks and then asked
// for the full state, but Mineflayer's sync ends at the FIRST full-state packet for the window, and
// the server sends one for almost every quick click. A late answer to an earlier click could end the
// wait, and when the server paused between two ticks for longer than the 80 ms quiet wait, the bot
// counted items from before its last clicks. Now a statistics request goes out right after the
// full-state request. The server answers it on its main thread in the order it got it, so once the
// answer is here, everything the server sent for the bot's earlier packets is here and applied. A
// server that never answers them switches the connection back to the old way.
const lidCounts=new WeakMap(),FIRST_ANSWER_MS=2000;
const answers=()=>require('../host/bridge').get().lib.answers;   // core/src/shared/answers.js
function lids(c){let m=lidCounts.get(c);if(!m){m=new Map();lidCounts.set(c,m);}return m;}
// Resolves true once the server has answered everything sent before it, false after ms (at most
// FIRST_ANSWER_MS until the connection's first answer).
async function statsBarrier(bot,ms){
 const s=answers().of(bot._client),was=s.off,ok=await answers().ask(bot,ms,{firstMs:FIRST_ANSWER_MS});
 if(s.off&&!was)log('warn','The server does not answer statistics requests; storage clicks on this connection are checked the older, slower way');
 return ok;
}
const barrierReady=bot=>answers().can(bot)&&!answers().of(bot._client).off&&!require('../config/click-mode').classic()&&typeof bot._syncWindow==='function';
// The full-state request, then the statistics request. 'proved': the statistics answer came, with
// a full state for this window before it. 'unproved': the full state came but the statistics answer
// didn't (yet), so the caller waits for a quiet moment as before. Neither: the sync failed.
async function fullState(bot,w,ms,message){
 let got=0;const ev=`setWindowItems:${w.id}`,on=()=>{got++;};bot.on?.(ev,on);
 try{
  bot._syncWindow(w)?.catch?.(()=>{});
  const ok=await statsBarrier(bot,ms);
  if(got)return ok?'proved':'unproved';
  throw Error(message);
 }finally{bot.removeListener?.(ev,on);}
}
// Ask the server for its complete container + player + cursor state and wait for it.
// The sync request is re-sent up to SYNC_TRIES times when the server doesn't answer
// (a lagging server can drop or ignore it; a late reply to an earlier request still
// counts). Only the last try abandons the session. A container that closed meanwhile
// fails at once instead of waiting.
const SYNC_TRIES=3;
async function serverSync(bot,w,timeout,message,opts){
 trackCursor(bot);
 const each=Math.max(1000,Math.min(6000,Math.floor(timeout/2)));let proved=false,tried=false;
 for(let attempt=1;;attempt++){
  if(w!==bot.inventory&&bot.currentWindow!==w)throw Error('Container closed or changed during transfer; reconcile before retrying');
  const barrier=barrierReady(bot);tried=tried||barrier;
  const run=ms=>barrier?()=>fullState(bot,w,ms,message).then(r=>{proved=r==='proved';}):()=>bot._syncWindow(w);
  // The last try's own wait is longer than its limit, so the limit ends it and the session is reset as before.
  if(attempt>=SYNC_TRIES){await cancel.network(run(timeout+1000),timeout,message,bot,opts);break;}
  try{await cancel.bounded(run(Math.max(1,each-50)),each,message,{grace:opts?.grace??cancel.GRACE_MS??0});break;}
  catch(e){if(e instanceof cancel.CancelledError||e.message!==message)throw e;
   log('warn',`${message.replace(/; no further clicks sent$/,'')} (try ${attempt}/${SYNC_TRIES}); asking again`);
   cancel.check();await wait(250*attempt);}
 }
 if(require('../config/click-mode').classic())return;
 // Then a quiet moment, which also catches corrections a server plugin sends a tick later; longer
 // when the statistics answer didn't come.
 const slow=!proved&&(tried||(answers().can(bot)&&answers().of(bot._client).off));
 await settlePackets(bot,slow?300:80,slow?2000:600);
}
// Others using the chest of an open window (1.27.0): the most players the server said had it open
// since the bot started opening it, minus the bot itself.
const lidOf=new WeakMap();
const lidKey=chest=>chest&&Number.isFinite(Number(chest.x))?`${Math.floor(chest.x)},${Math.floor(chest.y)},${Math.floor(chest.z)}`:null;
// Opening it makes the server send the count again, the bot included, so it starts from nothing.
function markLid(bot,chest){
 const c=bot?._client,k=lidKey(chest);if(!c?.on||!k)return null;watchLids(c);trackCursor(bot);const m=lids(c),now=Date.now();
 if(m.size>256)for(const [key,v] of m)if(now-v.at>600000)m.delete(key);
 m.set(k,{n:0,peak:0,at:now});return k;
}
// Barrels have no such count, so another bot that reported taking or bringing something since then
// (shared.reportContents) counts too.
function othersUsing(w){
 const o=lidOf.get(w);if(!o)return 0;const r=lidCounts.get(o.client)?.get(o.key),seen=r?Math.max(0,r.peak-1):0;
 return seen||(require('./others').since(o.at,[o.id]).length?1:0);
}
function sharedNote(w,name,put,gained){
 const id=windowOrigins.get(w);let chest=null;try{if(Number.isInteger(id))chest=registry.list().find(c=>c.id===id);}catch{}
 const what=gained<put?`${put-gained} of the ${put} ${name} the bot put in were taken out at the same time`:`${gained-put} more ${name} than the bot put in were added at the same time`;
 log('warn',`${chest?.name||'Chest'} (#${id}): ${what} by someone else with the chest open (another bot or a player); counted as stored`);
 if(Number.isInteger(id))require('./others').note(id,'someone else with the chest open',{item:name,put,gained});
}
function describeName(w,f){const i=w.slots.find(x=>x&&fp(x)===f);return i?.displayName||i?.name||'items';}
// Item totals by name over every slot of the window plus the cursor. Clicks only move
// items around inside this set, so a total that went down means items really left.
function totals(w){const t=new Map();for(const i of [...w.slots,w.selectedItem])if(i)t.set(i.name,(t.get(i.name)||0)+i.count);return t;}
function lostItems(before,after,names){const out=[];for(const n of new Set(names))if(n){const d=(before.get(n)||0)-(after.get(n)||0);if(d>0)out.push(`${d} ${n}`);}return out;}
// What is missing after a click. With someone else in the chest at the same time the window's total
// also falls by what they take ("90 cobbled_deepslate missing": a builder took them while the storage
// bot was putting some in), so then only the bot's own side counts, its slots and the cursor: the
// click may have moved the cursor's stack into the chest, and nothing else may be gone.
function tally(w){return {all:totals(w),own:totals({slots:w.slots.slice(w.inventoryStart),selectedItem:w.selectedItem}),cursor:w.selectedItem?{name:w.selectedItem.name,count:w.selectedItem.count}:null};}
function missing(w,was,names,slot){
 if(!othersUsing(w))return lostItems(was.all,totals(w),names);
 const own=new Map(was.own);
 const c=was.cursor,put=slot<w.inventoryStart&&c?c.count-(w.selectedItem?.name===c.name?w.selectedItem.count:0):0;
 if(put>0)own.set(c.name,(own.get(c.name)||0)-put);
 return lostItems(own,tally(w).own,names);
}
const fp=i=>i && describeItem(i).fingerprint;
const count=(w,f)=>w.containerItems().filter(i=>fp(i)===f).reduce((n,i)=>n+i.count,0);
function snapshot(chest,w,{allowRoleChange=false}={}){
 const updated=db.transaction(()=>{const row=registry.recordDetectedName(chest.id,require('./chest-name').readChestName(w.title));index.replaceChestContents(chest.id,w.containerItems());registry.updateScan(chest.id,w.inventoryStart);return row;})();
 if(!allowRoleChange&&updated.role!==chest.role)throw Error(`Chest ${updated.detected_name||updated.name} changed role to ${updated.role}; retry with updated chest assignments`);
 return updated;
}
function invalidate(chest){db.prepare('UPDATE chests SET last_scanned_at=NULL WHERE id=?').run(chest.id);}
function stackLimit(item){return require('./stack-size').stackSize(item)??1;}
function compatibleTargets(w,slots,f,item){return slots.filter(s=>{const i=w.slots[s];return i?fp(i)===f&&i.count<stackLimit(i):true;}).sort((a,b)=>Number(!!w.slots[b])-Number(!!w.slots[a]));}
function capacity(w,slots,f,item){return slots.reduce((n,s)=>{const i=w.slots[s];return n+(!i?stackLimit(item):fp(i)===f?Math.max(0,stackLimit(i)-i.count):0);},0);}
function room(w,f,item){return capacity(w,Array.from({length:w.inventoryStart},(_,i)=>i),f,item);}
function assertWindow(bot,w){trackCursor(bot);guardCursor(bot,w);if(bot.currentWindow!==w||require('../host/connection').getBot()!==bot)throw Error('Container closed or changed during transfer; reconcile before retrying');}
function canCloseWindow(bot,w){return require('../host/connection').getBot()===bot&&bot.currentWindow===w&&!w.selectedItem&&!unsafeWindows.has(w);}
async function closeWindow(bot,w){return cancel.network(()=>w.close(),5000,'Container close timed out',bot);}
// fn may run more than once: if an item gets stuck on the cursor (CURSOR_STUCK), the
// container is closed (the server puts the cursor item back into the bot's inventory,
// which no click translation can get wrong), opened again and fn runs again.
async function withWindow(bot,chest,fn){
 for(let round=0;;round++){
  const lk=markLid(bot,chest),at=Date.now();
  const w=await openChest(bot,chest);windowOrigins.set(w,chest.id);if(lk)lidOf.set(w,{client:bot._client,key:lk,at,id:chest.id});recentByBot.set(bot,[chest.id,...recentChests(bot).filter(id=>id!==chest.id)].slice(0,2));
  try{await wait(require('../config/speed').profile().openSettleMs);assertWindow(bot,w);
   // A leftover cursor item from an earlier click (and no transfer waiting for recovery): put it away first.
   if(!require('../config/click-mode').classic()&&w.selectedItem&&!holds.get()){await syncWindow(bot,w);assertWindow(bot,w);if(w.selectedItem)await putAwayCursor(bot,w,'left on the cursor from an earlier click');}
   return await fn(w);
  }catch(e){
   if(e.code!=='CURSOR_STUCK'||round>=3||bot.currentWindow!==w||require('../host/connection').getBot()!==bot)throw e;
   await clearCursorByClosing(bot,w);
  }finally{if(canCloseWindow(bot,w))await closeWindow(bot,w);require('./dropoff-watch').closedByUs(chest);}
 }
}
// Closing a container makes the server put the cursor item back into the bot's inventory.
async function clearCursorByClosing(bot,w){
 const c=w.selectedItem,name=c?.name,before=name?byName(w,name):0;
 if(name&&!playerSlots(w).some(s=>!w.slots[s]||(w.slots[s].name===name&&stackLimit(w.slots[s])-w.slots[s].count>=c.count)))throw Error(`${c.count} ${name} is stuck on the cursor and the bot's inventory is full, so closing the chest would drop it; reconnect the bot to clear it`);
 unsafeWindows.delete(w);
 await closeWindow(bot,w);
 await wait(Math.max(300,require('../config/speed').profile().clickDelayMs));await settlePackets(bot,150,1500);
 const inv=bot.inventory,after=name&&inv?.slots?inv.slots.slice(inv.inventoryStart??9,inv.inventoryEnd??45).reduce((n,i)=>n+(i?.name===name?i.count:0),0):0;
 if(inv)inv.selectedItem=null;
 if(!name){log('warn','Closed the chest to clear the cursor; opening it again.');return;}
 if(inv?.slots&&after<=before){
  // A real cursor item goes back into the inventory when the chest closes. Nothing came
  // back, so the server's report was not real: ignore that exact report from now on.
  const held=bot.heldItem,inHand=held&&held.name===name&&held.count===c.count;
  addGhost(bot,c);
  log('warn',`The server kept reporting ${c.count} ${name} on the cursor, but closing the chest returned nothing, so it is not really there${inHand?" (it matches the food the bot holds in its hand)":''}. Ignoring that report and opening the chest again.`);
  return;
 }
 log('warn',`Closed the chest to clear ${c.count} ${name} from the cursor; the bot now has ${after} ${name} (had ${before}). Opening it again.`);
}
const itemState=i=>({fingerprint:fp(i)||null,count:i?.count||0});
const sameState=(a,b)=>a.fingerprint===b.fingerprint&&a.count===b.count;
const stateFor=(f,n)=>({fingerprint:n?f:null,count:n});
// The pinned modern Mineflayer client predicts window clicks locally. Its
// _syncWindow requests the server's complete container + player + cursor state.
// A click promise or local updateSlot event alone is NOT an acknowledgement.
// Same item before and after a click, but a different identity: say what differs.
function driftNote(before,after){
 try{for(const a of after)for(const b of before)if(a&&b&&a.name===b.name&&fp(a)!==fp(b))return ` (${a.name} came back with different item data: ${require('./item-identity').explainDrift(b,a)})`;}catch{}
 return '';
}
// What the server sent while a click was being checked (for the Activity Log when the
// result makes no sense): slot updates, full window refreshes, cursor, dropped items.
function traceClick(bot){
 const out=[];const client=bot._client;if(!client?.on)return {stop(){},text:()=>''};
 const it=d=>!d?'empty':`${d.itemCount??d.count??'?'}x#${d.itemId??d.blockId??'?'}`;
 const fn=(data,meta)=>{
  const n=meta?.name||'';if(out.length>=24)return;
  if(n==='set_slot')out.push(`set_slot w${data.windowId} s${data.slot} ${it(data.item)}`);
  else if(n==='window_items')out.push(`window_items w${data.windowId} ${data.items?.length} slots, cursor ${it(data.carriedItem)}`);
  else if(n==='set_cursor_item'||n==='set_player_inventory'||n==='close_window'||n==='open_window'||n==='transaction'||n==='window_confirmation')out.push(`${n} ${JSON.stringify(data).slice(0,80)}`);
  else if(n==='spawn_entity')out.push(`spawn_entity type ${data?.type}`);
 };
 client.on('packet',fn);
 const sent=p=>{if(out.length<24&&p.name==='window_click'&&(!p.client||p.client===client)){const d=p.params;out.push(`SENT window_click w${d.windowId} state${d.stateId} slot${d.slot} button${d.mouseButton} mode${d.mode} changed[${(d.changedSlots||[]).map(c=>`${c.location}:${it(c.item)}`).join(',')}] cursor ${it(d.cursorItem)}`);}};
 sentHooks.add(sent);
 return {stop(){client.removeListener?.('packet',fn);sentHooks.delete(sent);},text:()=>out.join(' | ')||'no packets'};
}
const byName=(w,name)=>playerSlots(w).reduce((n,s)=>n+(w.slots[s]?.name===name?w.slots[s].count:0),0);
// Windows in which the server left a click undone at first (1.29.23). It may still carry that click
// out after the second try, which undoes it: later results then differ although nothing is lost.
const lateClicks=new WeakSet();
async function confirmedClick(bot,w,slot,button,expectedSlot,expectedCursor,options={}){
 const delay=require('../config/speed').profile().clickDelayMs, timeout=settings.transferSyncTimeoutMs??10000;
 const retries=settings.transferClickRetries??3;
 assertWindow(bot,w);
 if(!bot.supportFeature?.('stateIdUsed')||typeof bot._syncWindow!=='function')throw Error('Server inventory verification unavailable; the pinned Mineflayer revision and a modern protocol are required');
 const beforeSlot=itemState(w.slots[slot]),beforeCursor=itemState(w.selectedItem),beforeObjs=[w.slots[slot],w.selectedItem].filter(Boolean);
 const totalsStart=tally(w),namesStart=[w.slots[slot]?.name,w.selectedItem?.name];
 for(let attempt=0;attempt<=retries;attempt++){
  // A Dump pickup is planned right before its click (a hopper or player may change the
  // Dump any moment), so it is paced by the caller, not here.
  if(!(attempt===0&&options.noPreDelay))await wait(delay);assertWindow(bot,w);
  // Finish a verified stack if cancellation arrives mid-transfer, but do not
  // continue clicking indefinitely (e.g. a large right-click split).
  if(cancel.requested()&&!w.selectedItem)throw new cancel.CancelledError();
  if(!sameState(itemState(w.slots[slot]),beforeSlot)||!sameState(itemState(w.selectedItem),beforeCursor)){
   const e=Error(`Slot ${slot} changed before click; reconcile before retrying`);
   // No click of ours changed anything yet (an earlier attempt was confirmed to have no
   // effect). With an empty cursor a fresh plan is safe: e.g. the bot picked up an item
   // from the ground into this slot, or a player changed a Dump slot.
   if(!beforeCursor.count&&!w.selectedItem)e.code=options.livePickup?'DUMP_REPLAN':'NO_CLICK';
   // The cursor still holds exactly what it held: only the slot we were about to click
   // changed (an item picked up from the ground landed there, or the server resent it).
   // Nothing was clicked, so the caller can put the cursor somewhere else instead.
   else if(beforeCursor.count&&sameState(itemState(w.selectedItem),beforeCursor)){e.message=`Slot ${slot} changed before click; trying another slot`;e.code='TARGET_CHANGED';}
   else{
    // An earlier try of this very click, which the server hadn't dealt with when it was checked, may
    // have come through after all, also when it picked something up (1.29.23: "Slot 60 changed before
    // click", with the stack in hand).
    // The held stack itself moved before we clicked (the owner 1.20.1: "Slot 54 changed", the
    // first empty bot slot: the server put the cursor stack there on its own). Read the
    // server's real state; if every item is still in the window or on the cursor, nothing
    // was lost and the caller plans again from what is really there.
    unsafeWindows.add(w);await serverSync(bot,w,timeout,`Server inventory synchronization timed out at slot ${slot}; no further clicks sent`);assertWindow(bot,w);unsafeWindows.delete(w);
    if(attempt&&sameState(itemState(w.slots[slot]),expectedSlot)&&sameState(itemState(w.selectedItem),expectedCursor))return;
    const lost=missing(w,totalsStart,[...namesStart,w.slots[slot]?.name,w.selectedItem?.name],w.inventoryStart);
    if(!lost.length){e.message=`Slot ${slot} and the held stack changed before click (the server moved it); nothing was lost, planning again from the server's state`;e.code='DESYNC';}
    else e.message+=`; ${lost.join(', ')} missing`;
   }
   throw e;
  }
  // Until a server snapshot arrives, even an apparently empty cursor is unsafe.
  unsafeWindows.add(w);
  const watchName=options.livePickup?w.slots[slot]?.name:null,playerBefore=watchName?byName(w,watchName):0;
  const totalsBefore=tally(w),names=[w.slots[slot]?.name,w.selectedItem?.name];
  const trace=traceClick(bot);
  try{
   await cancel.network(()=>bot.clickWindow(slot,button,0),timeout,`Click timed out at slot ${slot}`,bot);
   await wait(delay);assertWindow(bot,w);
   await serverSync(bot,w,timeout,`Server inventory synchronization timed out at slot ${slot}; no further clicks sent`);
   assertWindow(bot,w);
  }catch(e){trace.stop();if(e instanceof cancel.CancelledError)throw e;throw Error(`Unconfirmed inventory click at slot ${slot}: ${e.message}`);}
  trace.stop();
  unsafeWindows.delete(w);
  const actualSlot=itemState(w.slots[slot]),actualCursor=itemState(w.selectedItem);
  if(sameState(actualSlot,expectedSlot)&&sameState(actualCursor,expectedCursor)){require('../config/speed').report('click-ok');return;}
  // A player may refill the clicked Dump slot immediately after our pickup.
  // The freshly synchronized cursor, not the mutable source slot, confirms what we picked up.
  if(options.livePickup&&sameState(actualCursor,expectedCursor))return;
  // ...or the stack changed just before our click landed: a hopper took some, or somebody topped it
  // up (1.29.22, a farmer unloading: "expected 0/56, received 0/64"). The cursor holds fewer or more
  // of the same item. The caller carries what the cursor holds, and puts what it didn't plan for back.
  if(options.livePickup&&!expectedSlot.count&&actualCursor.fingerprint===expectedCursor.fingerprint&&actualCursor.count>0)return;
  // A player-inventory slot may fill up from the ground at the same moment: the cursor
  // proves the click worked, and the slot holds our items plus possibly a pickup.
  if(slot>=w.inventoryStart&&sameState(actualCursor,expectedCursor)&&(expectedSlot.count===0||(actualSlot.fingerprint===expectedSlot.fingerprint&&actualSlot.count>=expectedSlot.count)))return;
  // Only retry if the fresh server snapshot confirms that the click had no effect.
  const unchanged=sameState(actualSlot,beforeSlot)&&sameState(actualCursor,beforeCursor);
  if(unchanged&&attempt<retries){
   // Some servers drop a click that arrives too soon (anti-cheat, lag). Back off a little more each time.
   log('warn',`Server did not apply click at slot ${slot}; retrying after confirmed unchanged inventory`,{attempt:attempt+1});require('../config/speed').report('click-ignored',`slot ${slot}`);lateClicks.add(w);await wait(delay*(attempt+1));continue;
  }
  // The server's own snapshot shows nothing moved and the cursor is empty: safe to plan again.
  if(unchanged&&!beforeCursor.count){
   const e=Error(`Server ignored ${attempt+1} clicks at slot ${slot}; nothing was moved`);
   e.code=options.livePickup?'DUMP_REPLAN':'NO_CLICK';e.ignored=true;throw e;
  }
  if(options.livePickup&&!actualCursor.count&&!sameState(actualSlot,beforeSlot)){
   // The stack left the Dump but is not on the cursor. If it went straight into the bot's
   // inventory (the server treated the click like a shift-click), that is a pickup.
   const gained=watchName?byName(w,watchName)-playerBefore:0;
   if(gained>0){if(!directLogged.has(bot)){directLogged.add(bot);log('warn',`The server put ${watchName} straight into the bot's inventory instead of on the cursor; treating it as picked up. Server packets: ${trace.text()} (bot version ${bot.version})`);}return;}
   // Gone from the Dump, not on the cursor, not in the bot: stop instead of trying again
   // (each retry could lose another stack, e.g. dropped on the ground).
   const e=Error(`Items left Dump slot ${slot} (${watchName||'?'}) but did not reach the cursor or the bot's inventory. Stopped so nothing else is lost. Server packets: ${trace.text()} (bot version ${bot.version})`);
   e.code='PICKUP_VANISHED';throw e;
  }
  const lost=missing(w,totalsBefore,[...names,w.slots[slot]?.name,w.selectedItem?.name],slot);
  const msg=`Server inventory verification failed at slot ${slot}: expected slot/cursor counts ${expectedSlot.count}/${expectedCursor.count}, received ${actualSlot.count}/${actualCursor.count}${driftNote(beforeObjs,[w.slots[slot],w.selectedItem])}`;
  // The server did something other than planned, but every item is still in the window or
  // on the cursor: nothing was lost. The caller puts the cursor away and plans again from
  // the server's real state instead of stopping.
  // Classic mode plans again only when someone else at the chest or a late click explains the difference.
 if(!lost.length&&(!require('../config/click-mode').classic()||othersUsing(w)||lateClicks.has(w))){const e=Error(`${msg}; nothing was lost, planning again from the server's state`);e.code='DESYNC';e.trace=trace.text();throw e;}
  throw Error(`${msg}; ${lost.length?`${lost.join(', ')} missing`:'nothing was lost'}; reconcile before retrying`);
 }
}
// Put whatever the server says is on the cursor into a free slot of the bot (or of the
// chest if the bot is full). Judged only by the server's fresh state, never by what the
// click was supposed to do: a click that picks something up instead of placing it is
// simply followed by another one, as long as no item disappears. If the server keeps
// reporting a cursor item that no click can place, the bot tells the server its cursor is
// empty and syncs again: a real item comes back in that reply, a phantom one does not.
// Returns how many items were put away. Errors: CURSOR_LOST (items disappeared),
// CURSOR_STUCK (a real item that cannot be placed: reconnect clears it).
async function putAwayCursor(bot,w,why='left on the cursor'){
 assertWindow(bot,w);if(!w.selectedItem)return 0;
 const delay=require('../config/speed').profile().clickDelayMs,timeout=settings.transferSyncTimeoutMs??10000;
 const syncMsg='Server inventory synchronization timed out while putting the cursor away';
 unsafeWindows.add(w);await serverSync(bot,w,timeout,syncMsg);assertWindow(bot,w);unsafeWindows.delete(w);
 if(!w.selectedItem)return 0;
 const first=w.selectedItem,names=new Set([first.name]);let ignored=0;
 for(let attempt=0;attempt<4&&w.selectedItem&&ignored<2;attempt++){
  const c=w.selectedItem,f=fp(c),n=c.count;names.add(c.name);
  const held=require('../bot/safe-hand').pickupSlots(bot,w);
  const fits=s=>{const i=w.slots[s];return !i||(fp(i)===f&&stackLimit(i)-i.count>=n);};
  const target=held.find(s=>w.slots[s]&&fits(s))??held.find(s=>!w.slots[s])??playerSlots(w).find(fits)??Array.from({length:w.inventoryStart},(_,i)=>i).find(s=>!w.slots[s]);
  if(target===undefined){const e=Error(`${n} ${c.name} is on the cursor and there is no free slot to put it in; reconnect the bot to clear it`);e.code='CURSOR_STUCK';throw e;}
  await wait(delay*(attempt+1));assertWindow(bot,w);
  const before={slot:itemState(w.slots[target]),cursor:itemState(w.selectedItem)},start=tally(w);
  unsafeWindows.add(w);
  try{await cancel.network(()=>bot.clickWindow(target,0,0),timeout,`Click timed out at slot ${target}`,bot);await wait(delay);assertWindow(bot,w);await serverSync(bot,w,timeout,syncMsg);assertWindow(bot,w);}
  catch(e){if(e instanceof cancel.CancelledError)throw e;throw Error(`Unconfirmed inventory click at slot ${target}: ${e.message}`);}
  unsafeWindows.delete(w);
  if(w.selectedItem)names.add(w.selectedItem.name);
  const lost=missing(w,start,[...names],target);
  if(lost.length){const e=Error(`${lost.join(', ')} disappeared while putting the cursor away; reconcile before retrying`);e.code='CURSOR_LOST';throw e;}
  if(sameState(itemState(w.slots[target]),before.slot)&&sameState(itemState(w.selectedItem),before.cursor)){ignored++;require('../config/speed').report('click-ignored','cursor put-away');}else ignored=0;
 }
 if(!w.selectedItem){log('warn',`Put away ${first.count} ${first.displayName||first.name} that was ${why}`);return first.count;}
 // Every click was ignored: test whether the reported cursor item is real.
 const ghost=w.selectedItem;w.selectedItem=null;
 unsafeWindows.add(w);await serverSync(bot,w,timeout,syncMsg);assertWindow(bot,w);unsafeWindows.delete(w);
 if(!w.selectedItem){log('warn',`The server reported ${ghost.count} ${ghost.displayName||ghost.name} on the cursor (${why}) but ignored every click to place them, and stopped reporting them once the bot said its cursor was empty. They were not really there; carrying on.`);return 0;}
 const e=Error(`${w.selectedItem.count} ${w.selectedItem.name} is stuck on the cursor; reconnect the bot (switch Log in off and on, or Restart) to clear it`);e.code='CURSOR_STUCK';throw e;
}
// Fast mode: shift-click several slots in a row, then ask the server for its state once.
// The caller checks the result by item totals. Any item left on the cursor is put away.
async function shiftMany(bot,w,slots){
 const p=require('../config/speed').profile(),timeout=settings.transferSyncTimeoutMs??10000;
 if(!bot.supportFeature?.('stateIdUsed')||typeof bot._syncWindow!=='function')throw Error('Server inventory verification unavailable');
 assertWindow(bot,w);if(w.selectedItem)await putAwayCursor(bot,w,'before shift-clicking');
 unsafeWindows.add(w);const trace=traceClick(bot);
 try{
  for(let k=0;k<slots.length;k++){
   if(k)await wait(p.shiftGapMs);assertWindow(bot,w);
   await cancel.network(()=>bot.clickWindow(slots[k],0,1),timeout,`Click timed out at slot ${slots[k]}`,bot);
  }
  await wait(p.shiftGapMs);assertWindow(bot,w);
  await serverSync(bot,w,timeout,'Server inventory synchronization timed out after shift-clicking; no further clicks sent');
  assertWindow(bot,w);
 }catch(e){trace.stop();if(e instanceof cancel.CancelledError)throw e;throw Error(`Unconfirmed shift-clicks (${slots.join(', ')}): ${e.message}`);}
 trace.stop();unsafeWindows.delete(w);
 if(w.selectedItem){log('warn',`Shift-clicks left ${w.selectedItem.count} ${w.selectedItem.name} on the cursor. Server packets: ${trace.text()}`);await putAwayCursor(bot,w,'left on the cursor by a shift-click');}
}
// Take a Dump stack with a shift-click: the server moves it straight into the bot's
// inventory (as much as fits), so nothing ever sits on the cursor. Checked against a
// fresh server snapshot like every other click. Returns how many items the bot gained.
// Errors: code DUMP_REPLAN (the slot changed before the click, or the server ignored
// every try: safe to plan again), PICKUP_VANISHED (items left the Dump but never
// arrived: stop), anything else (cursor occupied: recovery needed).
async function shiftPickup(bot,w,slot){
 const delay=require('../config/speed').profile().clickDelayMs, timeout=settings.transferSyncTimeoutMs??10000;
 const retries=settings.transferClickRetries??3;
 assertWindow(bot,w);
 if(!bot.supportFeature?.('stateIdUsed')||typeof bot._syncWindow!=='function')throw Error('Server inventory verification unavailable; the pinned Mineflayer revision and a modern protocol are required');
 if(w.selectedItem){await putAwayCursor(bot,w,'on the cursor before a pickup');const e=Error('Put a cursor item away first; planning again');e.code='DUMP_REPLAN';throw e;}
 const src=w.slots[slot];if(!src){const e=Error(`Dump slot ${slot} is empty now; planning again`);e.code='DUMP_REPLAN';throw e;}
 const f=fp(src),name=src.name,before=itemState(src),playerBefore=playerCount(w,f),nameBefore=byName(w,name);
 for(let attempt=0;attempt<=retries;attempt++){
  if(attempt)await wait(delay*attempt);
  assertWindow(bot,w);if(cancel.requested())throw new cancel.CancelledError();
  if(!sameState(itemState(w.slots[slot]),before)||w.selectedItem){const e=Error(`Slot ${slot} changed before click; planning again`);if(!w.selectedItem)e.code='DUMP_REPLAN';throw e;}
  unsafeWindows.add(w);const trace=traceClick(bot);
  try{
   await cancel.network(()=>bot.clickWindow(slot,0,1),timeout,`Click timed out at slot ${slot}`,bot);
   await wait(delay);assertWindow(bot,w);
   await serverSync(bot,w,timeout,`Server inventory synchronization timed out at slot ${slot}; no further clicks sent`);
   assertWindow(bot,w);
  }catch(e){trace.stop();if(e instanceof cancel.CancelledError)throw e;throw Error(`Unconfirmed inventory click at slot ${slot}: ${e.message}`);}
  trace.stop();
  unsafeWindows.delete(w);
  // The click left something on the cursor: put it into the bot's inventory (verified),
  // then count what arrived as usual.
  if(w.selectedItem){log('warn',`Shift-click at slot ${slot} left ${w.selectedItem.count} ${w.selectedItem.name} on the cursor. Server packets: ${trace.text()} (bot version ${bot.version})`);await putAwayCursor(bot,w,'left on the cursor by a shift-click');}
  const gained=playerCount(w,f)-playerBefore,gainedByName=byName(w,name)-nameBefore,after=itemState(w.slots[slot]);
  if(gained>0)return gained;
  if(gainedByName>0){log('warn',`${name} arrived in the bot's inventory with different item data; counting it by name`);return gainedByName;}
  if(sameState(after,before)){log('warn',`Server did not apply shift-click at slot ${slot}; retrying after confirmed unchanged inventory`,{attempt:attempt+1});continue;}
  if(!after.count||(after.fingerprint===before.fingerprint&&after.count<before.count)){
   const e=Error(`Items left Dump slot ${slot} (${name}) but did not reach the bot's inventory. Stopped so nothing else is lost. Server packets: ${trace.text()} (bot version ${bot.version})`);e.code='PICKUP_VANISHED';throw e;
  }
  const e=Error(`Dump slot ${slot} changed while the server processed the pickup; planning again`);e.code='DUMP_REPLAN';throw e;
 }
 const e=Error(`Server ignored ${retries+1} clicks at slot ${slot}; nothing was moved`);e.code='DUMP_REPLAN';e.ignored=true;throw e;
}
// All pickup, placement and cursor-return clicks are paced and verified before
// another click is allowed. Never attempt a blind cursor return on failure.
async function moveSlots(bot,w,source,targets,amount,f,options={}){
 const original=w.slots[source];
 pendingMoves.set(w,{source,f,originalCount:original?.count||0,sourceIsPlayer:source>=w.inventoryStart});
 try{await moveSlotsInner(bot,w,source,targets,amount,f,options);pendingMoves.delete(w);}catch(e){
  if(e.code==='DESYNC'){log('warn',e.message);await putAwayCursor(bot,w,'after a click with an unexpected result');e.code='REPLAN';}
  if(e.code==='DUMP_REPLAN'||e.code==='NO_CLICK'||e.code==='REPLAN')pendingMoves.delete(w);throw e;}
}
async function moveSlotsInner(bot,w,source,targets,amount,f,options){
 assertWindow(bot,w);if(w.selectedItem){if(require('../config/click-mode').classic())throw Error('Cursor already holds an item; manual recovery required');await putAwayCursor(bot,w,'on the cursor before a move');const e=Error('Put a cursor item away first; planning again');e.code='REPLAN';throw e;}
 const original=w.slots[source];if(fp(original)!==f||original.count<amount||!Number.isInteger(amount)||amount<=0)throw Error('Source changed');
 const originalCount=original.count, limit=stackLimit(original);
 await confirmedClick(bot,w,source,0,stateFor(f,0),stateFor(f,originalCount),options);
 let remaining=options.livePickup?Math.min(amount,w.selectedItem?.count||0):amount;
 // A target slot can change while the cursor holds the items (a ground pickup lands in the
 // empty slot we picked). Nothing was clicked then: skip it and use the next compatible
 // slot, re-reading the live window on each pass.
 for(let pass=0;remaining&&pass<3;pass++){
  const list=pass?compatibleTargets(w,targets,f,w.selectedItem||original):targets;
  for(const slot of list){
   if(!remaining)break;const i=w.slots[slot];if(i&&fp(i)!==f)continue;
   const space=(i?stackLimit(i):limit)-(i?.count||0),take=Math.min(space,remaining);
   if(take<=0)continue;
   if(fp(w.selectedItem)!==f||w.selectedItem.count<take)throw Error('Cursor changed during placement');
   const before=w.selectedItem.count, previous=i?.count||0;
   try{
    if(take===Math.min(space,before)){
     await confirmedClick(bot,w,slot,0,stateFor(f,previous+take),stateFor(f,before-take));
    }else{
     for(let j=0;j<take;j++){
      if(fp(w.selectedItem)!==f||w.selectedItem.count!==before-j)throw Error('Cursor changed during split');
      await confirmedClick(bot,w,slot,1,stateFor(f,previous+j+1),stateFor(f,before-j-1));
     }
    }
   }catch(e){
    if(e.code!=='TARGET_CHANGED')throw e;
    remaining-=before-(w.selectedItem?.count||0);
    log('warn',`${e.message} (the slot filled while the bot held ${w.selectedItem?.count||0} ${w.selectedItem?.name||'items'})`);
    continue;
   }
   remaining-=take;
  }
 }
 if(remaining)throw Error('Insufficient compatible slots; reconcile cursor before retrying');
 if(w.selectedItem){
  const cursor=w.selectedItem;
  if(fp(cursor)!==f)throw Error('Source slot changed; cannot safely return cursor remainder');
  if(options.livePickup){
   // Prefer the original slot, then another compatible slot with room for the whole remainder.
   await returnRemainder(bot,w,[source,...Array.from({length:w.inventoryStart},(_,i)=>i).filter(i=>i!==source)],f,'Dump refilled; no compatible space for cursor remainder');
  }else if(source<w.inventoryStart){
   // Back into the chest: the original slot, else (it changed meanwhile) another slot of
   // the same chest with room. The items stay on the side they came from.
   await returnRemainder(bot,w,[source,...Array.from({length:w.inventoryStart},(_,i)=>i).filter(i=>i!==source)],f,'Source slot changed and the chest has no room for the cursor remainder');
  }else{
   // The bot's own slot may fill with a picked-up item: any free bot slot will do.
   await returnRemainder(bot,w,[source,...playerSlots(w).filter(i=>i!==source)],f,'No free slot to return the cursor remainder to');
  }
 }
 if(w.selectedItem)throw Error('Cursor recovery failed');
}
// Put the whole cursor stack into the first slot of `slots` that can take all of it. A slot
// that changes just before the click (TARGET_CHANGED: nothing was clicked) is skipped.
async function returnRemainder(bot,w,slots,f,noRoom){
 for(let tries=0;w.selectedItem&&tries<5;tries++){
  const cursor=w.selectedItem;if(fp(cursor)!==f)throw Error('Cursor changed identity; cannot safely return cursor remainder');
  const dest=slots.find(i=>!w.slots[i]||(fp(w.slots[i])===f&&stackLimit(w.slots[i])-w.slots[i].count>=cursor.count));
  if(dest===undefined)throw Error(noRoom);
  try{await confirmedClick(bot,w,dest,0,stateFor(f,(w.slots[dest]?.count||0)+cursor.count),stateFor(f,0));}
  catch(e){if(e.code!=='TARGET_CHANGED')throw e;log('warn',e.message);}
 }
}
function playerSlots(w){return Array.from({length:w.inventoryEnd-w.inventoryStart},(_,i)=>w.inventoryStart+i);}
function playerCount(w,f){return playerSlots(w).reduce((n,s)=>n+(fp(w.slots[s])===f?w.slots[s].count:0),0);}
// A slot that changes before any click (the bot picked up a dropped item while sorting)
// is not an error: re-read the inventory and plan again. Extra items of the same kind
// that appeared in the bot's inventory are not cargo; they stay with the bot.
// entry (optional): the cargo entry ({count, baseline}). Its baseline follows the bot's own
// items that went in with whole stacks, and cargo kept in the hand moves to the baseline.
async function depositCargo(bot,w,f,amount,baseline,concurrent=false,interruptible=false,entry=null){
 const acct={extra:0,kept:0};
 const settle=n=>{if(entry){entry.baseline=Math.max(0,entry.baseline-acct.extra)+acct.kept;entry.count-=acct.kept;}if(acct.kept)log('info',`Kept ${acct.kept} in the bot's hand (its hand food)`);return n;};
 let done=0;const chestStart=count(w,f);
 for(let tries=0;;tries++){
  try{return settle(done+await depositOnce(bot,w,f,amount-done,baseline-acct.extra,concurrent,interruptible,acct));}
  catch(e){
   if(!['NO_CLICK','REPLAN'].includes(e.code)||tries>=5)throw e;
   done+=e.deposited||0;
   await syncWindow(bot,w);assertWindow(bot,w);if(w.selectedItem)await putAwayCursor(bot,w,'after a deposit click');
   if(w.selectedItem)throw e;
   const expected=baseline-acct.extra+amount-done,have=playerCount(w,f);
   if(have<expected){
    // A click went differently than planned but lost nothing (checked when it happened):
    // the missing cargo is in this chest now.
    if(e.code!=='REPLAN')throw Error('Carried quantity dropped after an inventory change; reconcile before retrying');
    const credit=Math.min(expected-have,amount-done);
    // Only if the chest really holds them (players may add to a Dump, so it may hold more), or
    // someone else in the chest can have taken them since.
    if(!othersUsing(w)&&count(w,f)-chestStart<done+credit)throw Error(`Carried quantity dropped by ${expected-have} and this chest did not gain them; reconcile before retrying`);
    done+=credit;
    // 1.29.22: the last stack also held some of the bot's own (its food), and those went in with it.
    acct.extra+=expected-have-credit;
   }else baseline+=have-expected;
   log('warn','Inventory changed during a deposit (a picked-up item or a click the server handled differently); planning again from the server state',{slotError:e.message});
   if(done>=amount)return settle(done);
  }
 }
}
// Items of a carried kind that turned up in the bot's inventory (picked up from the
// ground) are not cargo: raise the baseline so they stay with the bot. Never lowers it.
function absorbExtra(w,entries){
 if(w.selectedItem)return 0;let n=0;
 for(const e of entries){const extra=playerCount(w,e.fingerprint)-(e.baseline+e.count);if(extra>0){e.baseline+=extra;n+=extra;}}
 if(n)log('warn',`Bot picked up ${n} extra item(s) while sorting; they stay in its inventory`);
 return n;
}
// Before any click on a visit: cargo that is no longer in the bot (a potion used or thrown,
// an item whose data changed, ...) is dropped from the plan instead of stopping the sort.
// Nothing is in flight at that point, so this loses nothing; what is left stays with the bot.
function shrinkMissing(w,entries){
 if(w.selectedItem)return [];const gone=[];
 for(const e of entries){
  const have=playerCount(w,e.fingerprint);if(have>=e.baseline+e.count)continue;
  const missing=e.baseline+e.count-have;
  if(have<e.baseline){e.baseline=have;e.count=0;}else e.count=have-e.baseline;
  gone.push({name:e.displayName||e.name,missing});
 }
 if(gone.length)log('warn',`Left out of this sort because they are no longer in the bot's inventory as expected (used, thrown or changed): ${gone.map(g=>`${g.missing} ${g.name}`).join(', ')}`);
 return gone;
}
// Deposits whole stacks: splitting a stack takes one click per item (the owner saw fish going in
// one at a time). If a stack holds more than the cargo still to go, the rest (the bot's own
// items) goes in too and acct.extra says how many. The food stack in the bot's hand is never
// deposited: cargo that merged into it stays with the bot (acct.kept).
async function depositOnce(bot,w,f,amount,baseline,concurrent=false,interruptible=false,acct={extra:0,kept:0}){
 if(playerCount(w,f)<baseline+amount)throw Error('Carried quantity mismatch; expected '+(baseline+amount)+' of '+f+', observed '+playerCount(w,f));
 baseline=playerCount(w,f)-amount; // extra items picked up from the ground stay with the bot
 let remaining=amount;
 const slots=Array.from({length:w.inventoryStart},(_,i)=>i);
 const q=bot.quickBarSlot,hand=(w.inventoryEnd-w.inventoryStart===36&&Number.isInteger(q))?w.inventoryEnd-9+q:-1;
 let keepHand=false;try{keepHand=hand>=0&&!!w.slots[hand]&&require('../bot/safe-hand').plainFood(bot,w.slots[hand],require('../automation/food').getSettings());}catch{}
 const order=[...playerSlots(w).filter(s=>s!==hand),...(hand>=0&&!keepHand?[hand]:[])];
 for(const s of order){
  if(interruptible&&require('../host/cancellation').requested())break;
  if(!remaining)break;const i=w.slots[s];if(fp(i)!==f)continue;
  if(require('../config/speed').profile().shiftBatch){
   // Fast: shift-click every stack needed (whole stacks) in one go, checked once.
   const pick=[];let sum=0;for(const t of order){const x=w.slots[t];if(fp(x)!==f)continue;if(sum>=remaining)break;pick.push(t);sum+=x.count;}
   const before=count(w,f),playerBefore=playerCount(w,f),nm=describeName(w,f);
   try{await shiftMany(bot,w,pick);}catch(e){e.deposited=amount-remaining;throw e;}
   const left=playerBefore-playerCount(w,f),gained=count(w,f)-before,others=othersUsing(w)>0;
   // 1.27.0: with someone else in the chest at the same time (TorikNet: "the bot lost 256 and the
   // chest gained 192": the crafting bot was taking the same item), the chest's count says nothing
   // about this bot's deposit; what left the bot's inventory (read after every click was answered) went in.
   if(left<0||(!others&&(gained<0||(!concurrent&&gained!==left)||(concurrent&&gained<left)))){const e=Error(`Deposit verification failed: the bot lost ${left} and the chest gained ${gained}`);if(gained>=Math.max(0,left))e.code='REPLAN';throw e;}
   if(others&&gained!==left)sharedNote(w,nm,left,gained);
   if(!left)break;   // the chest has no room left for these
   const cargo=Math.min(left,remaining);acct.extra+=left-cargo;remaining-=cargo;
   continue;
  }
  const n=Math.min(i.count,room(w,f,i));if(n<=0)break;
  const before=count(w,f), playerBefore=playerCount(w,f),nm=describeName(w,f);
  try{await moveSlots(bot,w,s,compatibleTargets(w,slots,f,i),n,f);}catch(e){e.deposited=amount-remaining;throw e;}
  // The chest gaining exactly n is the proof; the bot may have picked up more of the same meanwhile.
  const left=playerBefore-playerCount(w,f),gained=count(w,f)-before,others=othersUsing(w)>0;
  if(left>n||(!others&&((!concurrent&&gained!==n)||(concurrent&&left!==n&&gained<n))))throw Error(`Deposit verification failed: the bot lost ${left} of ${n} ${nm} and the chest gained ${gained}`);
  if(others&&gained!==n)sharedNote(w,nm,n,gained);
  const cargo=Math.min(n,remaining);acct.extra+=n-cargo;remaining-=cargo;
 }
 // Whatever is left sits only in the hand stack: the bot keeps it as its hand food.
 if(remaining&&keepHand&&fp(w.slots[hand])===f&&playerCount(w,f)-(w.slots[hand]?.count||0)<=baseline-acct.extra){acct.kept+=remaining;remaining=0;}
 return amount-remaining-acct.kept;
}
// Carry as many verified stacks of the requested variant as will fit in a
// single trip. A durable delivery hold protects every potentially ambiguous
// click. Never silently retry a delivery after cargo has been picked up.
// opts.per: items per unit carried (a packed shulker box), so a restart can count what arrived.
async function transfer(bot,source,dest,f,limit,report=()=>{},{per=1}={}){
 await require('../automation/food').checkpoint(bot);cancel.check();
 return cancel.critical(async()=>{
  if(holds.get())throw Error('Transfer recovery required');
  const preflightError=(e,stage)=>{e.safePreflight=require('../host/connection').getBot()===bot&&!bot.currentWindow&&!bot.inventory?.selectedItem&&!holds.get();e.transferStage=stage;return e;};
  const label=c=>c.detected_name||c.name;
  let stock,space;
  report({stage:'checking source',current:label(source)});
  try{stock=await withWindow(bot,source,async w=>{snapshot(source,w);const items=w.containerItems().filter(i=>fp(i)===f);return {item:items[0],available:items.reduce((n,i)=>n+i.count,0)};});}catch(e){throw preflightError(e,'source');}
  if(!stock.available)return 0;
  report({stage:'checking delivery destination',current:label(dest)});
  try{space=await withWindow(bot,dest,async w=>{snapshot(dest,w);return room(w,f,stock.item);});}catch(e){throw preflightError(e,'destination');}
  if(!space)throw preflightError(Error(`Delivery destination ${label(dest)} has no compatible free space`),'destination');
  let amount=0,baseline=0,journal;
  const persist=extra=>holds.set(JSON.stringify({...journal,...extra}));
  report({stage:'collecting requested items',current:label(source),carried:0});
  try{await withWindow(bot,source,async w=>{
   snapshot(source,w);baseline=playerCount(w,f);const slots=require('../bot/safe-hand').pickupSlots(bot,w);
   const item=w.containerItems().find(i=>fp(i)===f);if(!item)return;
   const planned=Math.min(limit,space,count(w,f),capacity(w,slots,f,item));
   if(!planned)throw Error('No compatible inventory space for delivery');
   journal={kind:'delivery_batch',taskId:cancel.current?.()?.id??null,per,source:source.id,destination:dest.id,fingerprint:f,amount:planned,baseline,confirmedPicked:0,confirmedDelivered:0};
   let replans=0;
   while(amount<planned){
    cancel.navigationCheck();const i=w.containerItems().find(i=>fp(i)===f);if(!i)break;
    const n=Math.min(i.count,planned-amount,capacity(w,slots,f,i));if(!n)break;
    const before=count(w,f),playerBefore=playerCount(w,f);
    persist({phase:'pending',operation:'pickup',clickAmount:n});invalidate(source);
    try{await moveSlots(bot,w,i.slot,compatibleTargets(w,slots,f,i),n,f);}
    catch(e){
     // A click went differently than planned but lost nothing (checked when it happened),
     // or nothing was clicked: count what really moved and carry on from the server state.
     if(!['REPLAN','NO_CLICK'].includes(e.code)||++replans>5)throw e;
     await syncWindow(bot,w);if(w.selectedItem)await putAwayCursor(bot,w,'after a delivery pickup click');if(w.selectedItem)throw e;
     const gainedP=playerCount(w,f)-playerBefore,took=othersUsing(w)?gainedP:before-count(w,f);
     if(took<0||gainedP<took)throw Error(`Delivery pickup did not add up: the chest lost ${took} and the bot gained ${gainedP}; reconcile before retrying`);
     const cargo=Math.min(took,planned-amount);amount+=cargo;baseline+=gainedP-cargo;
     journal.confirmedPicked=amount;journal.baseline=baseline;
     db.transaction(()=>{snapshot(source,w);persist({phase:'verified',operation:'pickup'});})();
     log('warn',`Delivery pickup: ${e.message}. Re-read the inventory and carrying on (${amount}/${planned} picked up)`);
     report({stage:'collecting requested items',current:label(source),carried:amount});
     continue;
    }
    // The chest losing exactly n is the proof. More of the same item may have arrived in the
    // bot from the ground meanwhile: that stays with the bot (baseline), it is not cargo.
    const gainedP=playerCount(w,f)-playerBefore;
    if((!othersUsing(w)&&before-count(w,f)!==n)||gainedP<n||w.selectedItem)throw Error('Delivery pickup verification failed');
    if(gainedP>n){baseline+=gainedP-n;journal.baseline=baseline;}
    amount+=n;journal.confirmedPicked=amount;
    db.transaction(()=>{snapshot(source,w);persist({phase:'verified',operation:'pickup'});})();
    report({stage:'collecting requested items',current:label(source),carried:amount});
   }
  });}catch(e){if(!holds.get())throw preflightError(e,'source');throw e;}
  if(!amount)return 0;
  cancel.navigationCheck();report({stage:'walking to delivery destination',current:label(dest),carried:amount});
  await withWindow(bot,dest,async w=>{
   snapshot(dest,w);const item=playerSlots(w).map(s=>w.slots[s]).find(i=>fp(i)===f);
   if(room(w,f,item)<amount)throw Error(`Delivery destination ${label(dest)} capacity changed; carried items protected by recovery hold`);
   report({stage:'depositing requested items',current:label(dest),carried:amount});
   // Journal before the first deposit click; update confirmed progress only
   // after the server confirms the entire batch and the destination snapshot.
   // destBefore: after a restart mid-deposit, the destination's count shows how much arrived.
   journal.destBefore=count(w,f);persist({phase:'pending',operation:'deposit'});invalidate(dest);
   if(await depositCargo(bot,w,f,amount,baseline)!==amount)throw Error('Destination capacity changed');
   journal.confirmedDelivered=amount;db.transaction(()=>{snapshot(dest,w);persist({phase:'verified',operation:'deposit'});})();
  });
  holds.clear();return amount;
 });
}

async function syncWindow(bot,w){
 assertWindow(bot,w);
 if(!bot.supportFeature?.('stateIdUsed')||typeof bot._syncWindow!=='function')throw Error('Server inventory verification unavailable');
 unsafeWindows.add(w);
 await serverSync(bot,w,settings.transferSyncTimeoutMs??10000,'Recovery inventory synchronization timed out',{grace:0});
 assertWindow(bot,w);unsafeWindows.delete(w);
}
async function settleRecoveryWindow(bot){
 const w=bot.currentWindow;if(!w){if(bot.inventory?.selectedItem)throw Error('Cursor holds an item outside a known container');return null;}
 // An unresolved timed-out click could still be in flight. Never send a competing click.
 if(unsafeWindows.has(w))throw Error('Previous click has no confirmed response; reconnect and retry recovery before further clicks');
 const id=windowOrigins.get(w);if(!id)throw Error('Cannot identify the open container for recovery');
 await syncWindow(bot,w);
 if(w.selectedItem){
  const op=pendingMoves.get(w),f=fp(w.selectedItem);
  if(!op||f!==op.f||w.selectedItem.count>op.originalCount){
   const item=w.selectedItem;
   let metadata;try{metadata=JSON.stringify(require('./item-identity').canonical({type:item.type,name:item.name,metadata:item.metadata,nbt:item.nbt,components:item.components,removedComponents:item.removedComponents,componentMap:item.componentMap})).slice(0,4000);}catch{metadata='Metadata could not be serialized';}
   // A reconnect makes the server return it to the bot's inventory: safer than clicking.
   log('warn','Unidentified cursor; preserving server item and requesting session reset',{chestId:id,actualFingerprint:f,expectedFingerprint:op?.f,count:item.count,metadata});
   throw Error('Cannot identify cursor item safely');
  }
  const side=op.sourceIsPlayer?playerSlots(w):Array.from({length:w.inventoryStart},(_,i)=>i);
  for(let step=0;w.selectedItem&&step<side.length;step++){
   const cursor=w.selectedItem;if(fp(cursor)!==f)throw Error('Recovery cursor changed identity');
   const candidates=compatibleTargets(w,side,f,cursor);
   const slot=candidates.includes(op.source)?op.source:candidates[0];
   if(slot===undefined)throw Error('No compatible space on original side for cursor recovery');
   const previous=w.slots[slot]?.count||0,space=stackLimit(w.slots[slot]||cursor)-previous;
   const take=Math.min(space,cursor.count);
   try{await confirmedClick(bot,w,slot,0,stateFor(f,previous+take),stateFor(f,cursor.count-take));}
   catch(e){if(e.code!=='DESYNC')throw e;log('warn',e.message);break;}
  }
  if(w.selectedItem)await putAwayCursor(bot,w,'during recovery');
  if(w.selectedItem)throw Error('Cursor could not be safely returned');
 }
 const chest=registry.list().find(c=>c.id===id);if(!chest)throw Error('Open recovery chest is no longer registered');
 snapshot(chest,w,{allowRoleChange:true});pendingMoves.delete(w);
 await closeWindow(bot,w);return id;
}
module.exports={othersUsing,statsBarrier,shiftMany,isGhost,fixClickPacket,trackCursor,totals,putAwayCursor,shiftPickup,shrinkMissing,canCloseWindow,absorbExtra,closeWindow,recentChests,syncWindow,settleRecoveryWindow,transfer,fp,moveSlots,playerSlots,playerCount,depositCargo,snapshot,invalidate,room,withWindow,capacity,compatibleTargets,assertWindow,canCloseWindow,confirmedClick};
