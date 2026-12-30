// Unpack filled shulker boxes from a Drop-Off chest (Food & Settings page, settings key
// storage_unpack_shulkers, OFF by default).
// For each shulker box in the Drop-Off chest that has items in it, the bot:
//   1. takes it out of the Drop-Off chest (shift-click, checked with the server),
//   2. places it on a plain solid block next to itself (never on a container),
//   3. opens it with its plain hand food selected (the usual chest rule) and shift-clicks
//      everything out,
//   4. breaks the empty box and walks over the drop to pick it back up.
// The contents and the empty box are then stored by the usual inventory sort, so the box
// goes to a "Shulkers & containers" chest. A placed box is remembered (settings key
// storage_shulker_pending) until it is back in the bot's inventory, so after a crash or
// disconnect the next run goes back for it.
const {Vec3}=require('vec3');
const db=require('../host/database');
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const KEY='storage_unpack_shulkers',PENDING='storage_shulker_pending';
// Each storage bot remembers its own box (storage 1.24.0): the storage bot under PENDING, a helper
// under PENDING:<id>. Spots other bots have a box on are never used.
const holds=require('../storage/holds');
const pendingKey=()=>holds.key(PENDING);
function othersPending(){const mine=pendingKey();return holds.all(PENDING).filter(e=>e.key!==mine).map(e=>{try{return JSON.parse(e.value);}catch{return null;}}).filter(p=>p&&Number.isFinite(p.x));}
const taken=p=>othersPending().some(o=>o.x===p.x&&o.y===p.y&&o.z===p.z);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function getSetting(k){try{return db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;}catch{return undefined;}}
function setSetting(k,v){if(v==null)db.prepare('DELETE FROM settings WHERE key=?').run(k);else db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(k,v);}
function enabled(){return getSetting(KEY)==='on';}
function setEnabled(on){setSetting(KEY,on?'on':'off');return !!on;}
const SB=require('../storage/shulker-boxes');
const isShulker=SB.isShulker,filled=SB.filled;
// The stacks inside a shulker box item (network form), [] when empty.
const contents=i=>SB.rawContents(i).map(x=>x.raw);

const key=p=>`${p.x},${p.y},${p.z}`;
function online(bot){if(!bot?.entity||require('../host/connection').getBot()!==bot)throw Error('Bot disconnected while unpacking a shulker box');}
// Free slots in the main inventory and hotbar, not counting the hand slot (it holds food).
function freeSlots(bot){
 const s=bot.inventory?.slots||[],hand=36+(bot.quickBarSlot??0);let n=0;
 for(let k=9;k<45;k++)if(k!==hand&&!s[k])n++;return n;
}
function countByName(bot,name,pred=()=>true){return (bot.inventory?.items?.()||[]).filter(i=>i.name===name&&pred(i)).reduce((n,i)=>n+i.count,0);}
// Blocks that do something when right-clicked, or that a box should not sit on.
const INTERACTIVE=/chest|barrel|shulker|hopper|furnace|smoker|table|anvil|door|gate|button|lever|bed|sign|bell|lectern|loom|stonecutter|grindstone|beacon|brewing|enchant|dispenser|dropper|crafter|note_block|jukebox|repeater|comparator|daylight|respawn|lodestone|cake|campfire|cauldron|composter|spawner|command|structure|jigsaw|pot|bookshelf|vault|trial|ice$|slime|honey|soul_sand|magma|piston|observer|tnt|portal/;
function solidFloor(b){return !!b&&b.boundingBox==='block'&&(!Array.isArray(b.shapes)||b.shapes.length===1&&b.shapes[0][1]===0&&b.shapes[0][4]===1)&&!INTERACTIVE.test(b.name);}
function air(b){return !!b&&(b.name==='air'||b.name==='cave_air'||b.name==='void_air');}
// A spot next to the bot to put the box down: air with air above (the lid opens upward), on a
// plain solid block, not where the bot stands, within reach of the bot's eyes.
// 1.26.5: other players standing near a box pick up its drop when it is broken (a packed box
// was lost that way in the hall where the bots wait), so keep boxes away from them.
const othersNear=(bot,p,r=2.5)=>Object.values(bot.players||{}).map(x=>x?.entity).filter(e=>e&&e!==bot.entity&&e.position&&e.position.distanceTo(p.offset(.5,.5,.5))<r);
// Other bots' packing boxes standing within r blocks of this bot (1.27.0: sorting waits for them).
const dimName=d=>String(d||'').replace(/^minecraft:/,'');
function otherBoxesNear(bot,r=4){
 const me=bot?.entity?.position;if(!me)return [];const dim=dimName(bot.game?.dimension);
 return othersPending().filter(p=>(!p.dimension||!dim||dimName(p.dimension)===dim)&&Math.hypot(p.x+.5-me.x,p.z+.5-me.z)<=r&&Math.abs(p.y-me.y)<=3);
}
// 1.26.12: timings of the pick-up after a break (the tests shorten them).
const PICKUP={searchMs:20000,settleMs:600,pollMs:200,clearMs:500,clearWaitMs:60000};
const CLEAR_STILL=2.5,CLEAR_MOVING=7,MISSED='storage_missed_box_pickups';
const who=e=>e.username||'a player';
// Before breaking a packed box (1.26.12, 2026-12-26: 7 packed boxes in 40 hours weren't picked
// back up in the busy middle of the storage room, and at least one was lost): a drop can be
// picked up about half a second after the break, and a walking bot covers 2 blocks in that time.
// Wait (up to a minute) until nobody stands within 2.5 blocks of the box and nobody within 7
// blocks is moving. An empty box keeps the old wait (3 blocks, 30 s): losing one costs nothing.
async function waitClear(bot,p,name,report,packed){
 if(!packed){for(let i=0;i<30&&othersNear(bot,p,3).length;i++){if(!i)report({stage:`waiting for ${othersNear(bot,p,3).map(who).join(', ')} to step away from the ${name}`});await wait(1000);}return [];}
 const c=p.offset(.5,.5,.5),seen=new Map(),until=Date.now()+PICKUP.clearWaitMs;let told=false,blocking=[];
 for(;;){
  blocking=[];
  for(const e of othersNear(bot,p,CLEAR_MOVING)){
   const k=e.id??e.username,last=seen.get(k);seen.set(k,e.position.clone());
   if(e.position.distanceTo(c)<CLEAR_STILL||!last||last.distanceTo(e.position)>0.15)blocking.push(e);
  }
  if(!blocking.length||Date.now()>=until)break;
  if(!told){told=true;report({stage:`waiting for ${blocking.map(who).join(', ')} to move away from the packed ${name}`});}
  await wait(PICKUP.clearMs);
 }
 if(blocking.length)log('info',`Breaking the packed ${name} at ${key(p)} with ${blocking.map(who).join(', ')} still nearby (waited ${Math.round(PICKUP.clearWaitMs/1000)} s)`);
 return blocking.map(who);
}
// Which other bot holds a packed box this bot broke but didn't pick up (1.26.12): a filled box
// of that colour with the same number of the same item in it. checked: how many bots were looked at.
const carried=b=>[...(b.inventory?.items?.()||[]),...((b.currentWindow?.slots)||[]).filter(Boolean)];
const boxCount=i=>SB.rawContents(i).reduce((s,{raw:x})=>s+(x.itemCount??x.count??0),0);
function whoHas(bot,name,expect){
 const R=require('../storage/roster'),others=R.others(bot);
 if(!expect||!others.length)return {checked:others.length,holder:null};
 for(const o of others){
  const b=o.bot;
  for(const i of carried(b)){
   if(i?.name!==name||!filled(i))continue;
   if(boxCount(i)!==expect.count)continue;
   const raws=SB.rawContents(i).map(x=>x.raw);
   const names=raws.map(x=>b.registry?.items?.[x.itemId]?.name).filter(Boolean);
   if(expect.name&&names.length&&names.some(x=>x!==expect.name))continue;
   return {checked:others.length,holder:{id:o.id,name:o.name||b.username||`bot ${o.id}`,storageBot:R.isStorageBot(o.id)}};
  }
 }
 return {checked:others.length,holder:null};
}
// Ask the bot that has the box to go home and dump, as its job allows (Drop inventory plugin).
function askHome(holder,what){
 const home=require('../host/bridge').shared().homeDump;if(typeof home?.sendHome!=='function')return false;
 try{const r=home.sendHome(holder.id);log('info',`${holder.name} picked up the packed ${what}; asked it to bring it to the dump chest${r?.message?`: ${r.message}`:''}`);return true;}
 catch(e){log('warn',`${holder.name} picked up the packed ${what} and could not be sent to the dump chest: ${e.message}`);return false;}
}
// The last 20 packed boxes that weren't picked back up (settings key storage_missed_box_pickups).
// Only a record: a bot is sent home (askHome) right after the pick-up, never because of an entry.
function missedList(){try{const l=JSON.parse(getSetting(MISSED)||'[]');return Array.isArray(l)?l:[];}catch{return [];}}
// 1.27.3: an entry goes away once the bot that had the box no longer carries it. It stays while
// that bot is offline, and when no bot was seen with the box (that one may really be lost).
function clearReturned(){
 const list=missedList(),bots=require('../storage/roster').others(null);
 const kept=list.filter(e=>{
  if(!e?.holder)return true;
  const o=bots.find(x=>x.name===e.holder||x.bot.username===e.holder);if(!o)return true;
  const n=parseInt(e.contents,10);
  return carried(o.bot).some(i=>i?.name===e.box&&filled(i)&&(!Number.isFinite(n)||boxCount(i)===n));
 });
 if(kept.length!==list.length)setSetting(MISSED,JSON.stringify(kept));
 return list.length-kept.length;
}
function noteMissed(entry){
 clearReturned();const list=missedList();
 list.push(entry);setSetting(MISSED,JSON.stringify(list.slice(-20)));
}
function findSpot(bot,exclude=[]){
 const me=bot.entity.position,feet=me.floored(),eye=me.offset(0,bot.entity.eyeHeight||1.62,0),out=[];
 const minY=require('../config/settings').storageMinY??-Infinity,ex=new Set([...exclude,...othersPending()].map(key));
 for(let dy=-1;dy<=1;dy++)for(let dx=-2;dx<=2;dx++)for(let dz=-2;dz<=2;dz++){
  const p=feet.offset(dx,dy,dz);if(p.y<minY||ex.has(key(p)))continue;
  // Not where the bot's body is (0.6 wide, 1.8 tall).
  if(p.x<me.x+.3&&p.x+1>me.x-.3&&p.z<me.z+.3&&p.z+1>me.z-.3&&p.y<me.y+1.8&&p.y+1>me.y)continue;
  if(!air(bot.blockAt(p))||!air(bot.blockAt(p.offset(0,1,0))))continue;
  if(!solidFloor(bot.blockAt(p.offset(0,-1,0))))continue;
  const top=p.offset(.5,0,.5),d=eye.distanceTo(top);if(d>4||d<1)continue;
  // The bot must see the top face of the floor block.
  const delta=top.minus(eye),hit=bot.world?.raycast?.(eye,delta.scaled(1/d),d+.1);
  if(hit&&!(hit.position.x===p.x&&hit.position.y===p.y-1&&hit.position.z===p.z))continue;
  out.push({p,d,crowd:othersNear(bot,p).length,next:othersNear(bot,p,1.8).length});
 }
 // 1.27.0: right next to another bot or player only when nothing else is free (TorikNet: a packing
 // box there boxed a storage bot in, and it gave up on every chest).
 return out.sort((a,b)=>(a.next>0)-(b.next>0)||(a.crowd>0)-(b.crowd>0)||a.d-b.d).map(x=>x.p);
}
async function holdFood(bot){
 const ok=await require('./food').ensureHandFood?.(bot);
 try{await require('../bot/safe-hand').select(bot);}catch(e){if(!ok)throw e;}
}
// Open the placed box, shift-click everything out, then break it and pick it up again.
async function emptyAndCollect(bot,p,name,report){
 online(bot);const t=require('../storage/transfer');
 const box={id:null,name:'Shulker box being unpacked',role:'unpack',x:p.x,y:p.y,z:p.z};
 const b=bot.blockAt(p);if(!isShulker(b))return {collected:false,missing:true};
 name=name||b.name;
 // Pick-up check: count empty boxes of this colour before breaking.
 let took=0;
 if(freeSlots(bot)<1)throw Error('No free slot for the shulker box contents');
 await holdFood(bot);
 await require('../bot/chest-access').open(bot,box).then(async w=>{
  try{
   await wait(require('../config/speed').profile().openSettleMs);
   const slots=w.containerItems().map(i=>i.slot);
   if(slots.length){
    const before=t.totals(w),inBox=()=>w.containerItems().reduce((n,i)=>n+i.count,0),start=inBox();
    report({stage:`emptying a ${name}`});
    await t.shiftMany(bot,w,slots);
    if(inBox())await t.shiftMany(bot,w,w.containerItems().map(i=>i.slot));
    took=start-inBox();
    const after=t.totals(w);let lost=0;for(const [k,v] of before)lost+=Math.max(0,v-(after.get(k)||0));
    if(lost)throw Error(`${lost} items went missing while emptying the shulker box; stopped`);
    if(inBox())throw Error(`The bot's inventory filled up while emptying the shulker box at ${key(p)}; it stays there until the next sort`);
   }
  }finally{if(bot.currentWindow===w)await t.closeWindow(bot,w);}
 });
 const r=await breakAndCollect(bot,p,name,report,{filled:false});
 return {...r,items:took};
}
// Break a placed box and walk over the drop until the bot holds one more box of that colour,
// empty (filled:false) or with items in it (filled:true, a box the bot just packed).
// Mineflayer picks the dig time from the held item; food is fine (no tool needed).
async function breakAndCollect(bot,p,name,report=()=>{},{filled:wantFilled=false,expect=null}={}){
 online(bot);const kind=i=>wantFilled?filled(i):!filled(i),what=wantFilled?'packed':'empty';
 const before=countByName(bot,name,kind);
 report({stage:`breaking the ${what} ${name}`});
 const block=bot.blockAt(p);if(!isShulker(block))throw Error(`The shulker box at ${key(p)} is gone`);
 // Wait for other players to step away, or they may pick up the drop (1.26.12: see waitClear).
 await waitClear(bot,p,name,report,wantFilled);
 const near=()=>othersNear(bot,p,4).map(e=>e.username||'a player');
 await cancel.network(()=>bot.dig(block,true),20000,`Breaking the shulker box at ${key(p)} timed out`,bot);
 // Walk over the drop.
 const {goals}=require('../host/pathfinder'),{navigate}=require('../host/navigation');
 const got=()=>countByName(bot,name,kind)>before;
 for(let tries=0;tries<3&&!got();tries++){
  await wait(PICKUP.settleMs);if(got())break;
  const drop=Object.values(bot.entities||{}).filter(e=>e?.name==='item'&&e.position&&e.position.distanceTo(p.offset(.5,.5,.5))<4).sort((a,b)=>a.position.distanceTo(p)-b.position.distanceTo(p))[0];
  const at=drop?drop.position.floored():p;
  try{await navigate(bot,new goals.GoalBlock(at.x,at.y,at.z),{attempts:1,description:`pick up the ${what} ${name}`});}catch(e){if(e instanceof cancel.CancelledError)throw e;}
  for(let k=0;k<10&&!got();k++)await wait(PICKUP.pollMs);
 }
 // 1.28.4 (a full box was given up on 3 s after it was broken; items lie for 5 minutes): keep looking a while, for the box itself and further out. It may have rolled off an edge.
 const isDrop=e=>{if(e?.name!=='item'||!e.position)return false;try{return isShulker(e.getDroppedItem?.());}catch{return false;}};
 for(const until=Date.now()+PICKUP.searchMs;!got()&&!isShulker(bot.blockAt(p))&&Date.now()<until;){
  cancel.check();online(bot);
  const drop=Object.values(bot.entities||{}).filter(e=>isDrop(e)&&e.position.distanceTo(p.offset(.5,.5,.5))<16).sort((a,b)=>a.position.distanceTo(bot.entity.position)-b.position.distanceTo(bot.entity.position))[0];
  report({stage:drop?`walking to the ${what} ${name} at ${key(drop.position.floored())}`:`looking for the ${what} ${name}`});
  if(drop){const at=drop.position.floored();try{await navigate(bot,new goals.GoalNear(at.x,at.y,at.z,0),{attempts:1,description:`pick up the ${what} ${name}`});}catch(e){if(e instanceof cancel.CancelledError)throw e;}}
  else if(whoHas(bot,name,expect).holder)break;
  await wait(PICKUP.pollMs);
 }
 // 1.26.8 (the owner, 2026-12-26: a box of tuff sat on the floor by storage): the server didn't
 // confirm the break, the box stayed placed, and the note below was cleared, so nothing came
 // back for it. Break it again (twice); if it's still there keep the note for the next run.
 for(let again=0;again<2&&!got()&&isShulker(bot.blockAt(p));again++){
  report({stage:`the ${name} at ${key(p)} is still placed; breaking it again`});
  try{await cancel.network(()=>bot.dig(bot.blockAt(p),true),20000,`Breaking the shulker box at ${key(p)} timed out`,bot);}catch(e){if(e instanceof cancel.CancelledError)throw e;}
  for(let k=0;k<10&&!got();k++)await wait(PICKUP.pollMs);
  if(!got()){try{await navigate(bot,new goals.GoalBlock(p.x,p.y,p.z),{attempts:1,description:`pick up the ${what} ${name}`});}catch(e){if(e instanceof cancel.CancelledError)throw e;}for(let k=0;k<10&&!got();k++)await wait(PICKUP.pollMs);}
 }
 if(!got()&&isShulker(bot.blockAt(p)))throw Error(`The ${what} ${name} at ${key(p)} didn't break (the server kept it placed); it stays noted and the next run picks it up`);
 setSetting(pendingKey(),null);
 // 1.26.6: the box was already emptied; losing the empty box (usually another of our bots
 // picked it up and will sort it) must not fail the unpack whose items are already out.
 if(!got()&&!wantFilled){const n=near();report({stage:`the empty ${name} at ${key(p)} wasn't picked up${n.length?` (near it: ${n.join(', ')})`:''}; carrying on`});return {collected:false};}
 // 1.26.12: name what was in the box, and which bot picked it up if one of ours did. Another
 // storage bot sorts a box it picked up into storage itself, so that counts as packed.
 if(!got()){
  let {checked,holder}=whoHas(bot,name,expect);const n=near(),inside=expect?.label?` (${expect.label})`:'';
  // A bot in another thread is asked over there, and goes home from there.
  const far=!holder&&expect?await require('../plugin/from-afar').whoHas(name,expect,`${name}${inside}`):null;if(far)holder=far;
  noteMissed({at:new Date().toISOString(),bot:bot.username||null,spot:key(p),box:name,contents:expect?.label||null,near:n,holder:holder?.name||null});
  if(holder?.storageBot){report({stage:`${holder.name} picked up the packed ${name}${inside}; it sorts it into storage`});return {collected:false,holder:holder.name};}
  // 1.27.2: any other bot of ours is asked to bring it to the dump chest, where it gets sorted.
  // Only when it can't be asked does the task still fail.
  if(holder&&(far?far.sentHome:askHome(holder,`${name}${inside}`))){report({stage:`${holder.name} picked up the packed ${name}${inside}; it brings it to the dump chest`});return {collected:false,holder:holder.name,sentHome:true};}
  if(holder)throw Error(`Broke the ${what} ${name}${inside} at ${key(p)} but ${holder.name} picked it up; it stays with that bot until it is put in storage`);
  throw Error(`Broke the ${what} ${name}${inside} at ${key(p)} but could not pick it up${n.length?` (near it: ${n.join(', ')})`:''}${checked?'; none of the bots has it, so it may be lost':''}`);
 }
 return {collected:true};
}
// Finish a box placed by an earlier run that was interrupted.
async function resume(bot,report){
 const raw=getSetting(pendingKey());if(!raw)return 0;let p;try{p=JSON.parse(raw);}catch{setSetting(pendingKey(),null);return 0;}
 if(p.dimension&&bot.game?.dimension&&p.dimension!==bot.game.dimension)return 0;
 const pos=new Vec3(p.x,p.y,p.z);
 if(!bot.blockAt(pos)){const {goals}=require('../host/pathfinder'),{navigate}=require('../host/navigation');
  try{await navigate(bot,new goals.GoalNear(pos.x,pos.y,pos.z,3),{attempts:1,description:`go back to the shulker box at ${key(pos)}`});}catch(e){if(e instanceof cancel.CancelledError)throw e;}}
 if(!isShulker(bot.blockAt(pos))){setSetting(pendingKey(),null);return 0;}
 log('info',`Going back to the shulker box left at ${key(pos)}`);
 await emptyAndCollect(bot,pos,p.name,report);setSetting(pendingKey(),null);return 1;
}
// Put a shulker box from the bot's inventory down: at `at` (the shulker work spot, Trash &
// compacting page) when given, else on a free spot next to the bot (findSpot). The spot is
// remembered (storage_shulker_pending) until the box is picked up again, so an interrupted
// run goes back for it. Returns the position, or null when it found nowhere to put it.
async function place(bot,item,name,{at=null}={}){
 const t=require('../storage/transfer'),f=t.fp(item);
 if(at){
  at=new Vec3(at.x,at.y,at.z);
  if(bot.entity.position.distanceTo(at.offset(.5,.5,.5))>3.5){const {goals}=require('../host/pathfinder'),{navigate}=require('../host/navigation');
   await navigate(bot,new goals.GoalNear(at.x,at.y,at.z,2),{attempts:2,description:'go to the shulker work spot'});}
  // Another storage bot is using the work spot: wait for it (a box takes a few seconds), then use
  // a free spot next to it.
  for(let k=0;k<30&&taken(at);k++){cancel.activity('Waiting for another storage bot to finish at the shulker work spot');await cancel.sleep(require('../config/speed').delay('wait',2000,1000));}
  if(taken(at)){log('info',`Another storage bot is still using the shulker work spot ${key(at)}; using a free spot next to it`);at=null;}
  else if(othersNear(bot,at,1.8).length){log('info',`Someone is standing right next to the shulker work spot ${key(at)}; using a free spot instead`);at=null;}   // 1.27.0
  else if(!air(bot.blockAt(at)))throw Error(`The shulker work spot ${key(at)} isn't free (it needs air, with a solid block under it)`);
 }
 const tried=[];let placed=null;
 for(let a=0;a<3&&!placed;a++){
  const spot=at?(a===0?at:null):findSpot(bot,tried)[0];if(!spot)break;tried.push(spot);
  // Claimed before the first wait, so another storage bot never picks the same spot.
  setSetting(pendingKey(),JSON.stringify({x:spot.x,y:spot.y,z:spot.z,name,dimension:bot.game?.dimension||null,at:Date.now()}));
  const held=(bot.inventory.items()||[]).find(i=>t.fp(i)===f)||item;
  try{await cancel.network(()=>bot.equip(held,'hand'),10000,'Equipping the shulker box timed out',bot);}catch(e){setSetting(pendingKey(),null);throw e;}
  if(!isShulker(bot.heldItem)){setSetting(pendingKey(),null);throw Error('Could not hold the shulker box to place it');}
  const ref=bot.blockAt(spot.offset(0,-1,0));
  try{await bot.lookAt(spot.offset(.5,0,.5),true);await bot.placeBlock(ref,new Vec3(0,1,0));}catch(e){if(e instanceof cancel.CancelledError)throw e;log('warn',`Could not place the shulker box at ${key(spot)}`,{error:e.message});}
  await wait(require('../config/speed').delay('wait',250,150));
  if(isShulker(bot.blockAt(spot)))placed=spot;else setSetting(pendingKey(),null);
 }
 await holdFood(bot);
 return placed;
}
// Unpack every filled shulker box in the Drop-Off chest that fits in the bot's inventory.
// Leaves the contents and empty boxes in the bot's inventory; the caller sorts them.
async function fromDump(bot,drop,report=()=>{}){
 const t=require('../storage/transfer'),label=c=>c.detected_name||c.name;
 let boxes=0,items=0,reason='';
 boxes+=await resume(bot,report);
 for(let round=0;round<27;round++){
  cancel.check();online(bot);
  if(bot.currentWindow||bot.inventory?.selectedItem)throw Error('Close the current container or reconcile the cursor first');
  // Take one filled box from the Drop-Off chest, if its contents (and the box) fit.
  let taken=null;
  await t.withWindow(bot,drop,async w=>{
   t.snapshot(drop,w);
   const free=require('../bot/safe-hand').pickupSlots(bot,w).filter(s=>!w.slots[s]).length;
   const all=w.containerItems().filter(filled);if(!all.length){reason=reason||'none left';return;}
   const i=all.find(x=>contents(x).length+1<=free);
   if(!i){reason=`not enough free slots for a full shulker box (${free} free)`;return;}
   const f=t.fp(i),before=t.playerCount(w,f);
   const n=await t.shiftPickup(bot,w,i.slot);
   if(n<1||t.playerCount(w,f)<before+1)throw Error('Taking the shulker box from the Drop-Off chest could not be verified');
   t.snapshot(drop,w);taken={name:i.name,fp:f,stacks:contents(i).length};
  });
  if(!taken)break;
  // Place it.
  online(bot);report({stage:`placing a ${taken.name}`});
  const item=(bot.inventory.items()||[]).find(i=>t.fp(i)===taken.fp);
  if(!item)throw Error('The shulker box taken from the Drop-Off chest is not in the bot\'s inventory');
  const placed=await place(bot,item,taken.name);
  if(!placed){reason='no free spot to place the shulker box next to the Drop-Off chest (it needs air with air above, on a plain solid block)';break;}
  log('info',`Placed a ${taken.name} at ${key(placed)} to unpack it`);
  const r=await emptyAndCollect(bot,placed,taken.name,report);
  boxes++;items+=r.items||0;log('info',`Unpacked a ${taken.name} from ${label(drop)}: ${r.items||0} items`);
  report({stage:`unpacked ${boxes} shulker box(es)`});
 }
 return {boxes,items,reason};
}
module.exports={clearReturned,otherBoxesNear,enabled,setEnabled,isShulker,contents,filled,findSpot,freeSlots,fromDump,resume,emptyAndCollect,breakAndCollect,place,holdFood,waitClear,whoHas,askHome,_pickup:PICKUP};
