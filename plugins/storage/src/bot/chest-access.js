// Shared, collision-aware chest access. Coordinates are world-space doubles;
// no 32-bit packing (bases may be far from spawn).
const {Vec3}=require('vec3');
const {goals}=require('../host/pathfinder');
const {storageMinY}=require('../config/settings');
const {navigate,ready}=require('../host/navigation');
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const pattern=/^(chest|trapped_chest|barrel|(?:[a-z_]+_)?shulker_box)$/;
const supported=b=>b&&pattern.test(b.name);
const key=p=>`${p.x},${p.y},${p.z}`;
const same=(a,b)=>a&&b&&a.x===b.x&&a.y===b.y&&a.z===b.z;
const label=c=>c.detected_name||c.name||'Container';
const shutChests=require('../storage/shut-chests');
const cache=new WeakMap();
const FACE=[[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
const reach=4.25;
function halves(bot,p){
 const b=bot.blockAt(p);if(!supported(b))return [];
 const out=[b];if(!/^(chest|trapped_chest)$/.test(b.name))return out;
 const a=b.getProperties?.()||{};
 const clockwise={north:[1,0],east:[0,1],south:[-1,0],west:[0,-1]};
 if(!['left','right'].includes(a.type)||!clockwise[a.facing])return out;
 const [dx,dz]=clockwise[a.facing], sign=a.type==='left'?1:-1;
 const other=bot.blockAt(p.offset(dx*sign,0,dz*sign));const q=other?.getProperties?.()||{};
 if(other?.name===b.name&&q.facing===a.facing&&q.type===(a.type==='left'?'right':'left'))out.push(other);
 return out;
}
function canonical(bot,p){return halves(bot,p).map(b=>b.position).sort((a,b)=>a.x-b.x||a.y-b.y||a.z-b.z)[0]||p;}
function visibleHit(bot,stand,blocks){
 const eye=stand.offset(0,bot.entity.eyeHeight||1.62,0);let best=null;
 for(const b of blocks){
  // Aim at several interior points so a partially obscured chest can still be opened.
  // Also the middle of each side that faces open air (a chest walled in by other chests
  // often has only one usable side).
  const faces=FACE.map(([x,y,z])=>[x,y,z]).filter(([x,y,z])=>{const q=bot.blockAt(b.position.offset(x,y,z));return empty(q)||feet(q);}).map(([x,y,z])=>[.5+.4*x,.45+.4*y,.5+.4*z]);
  for(const [x,y,z] of [[.5,.5,.5],[.25,.35,.5],[.75,.35,.5],[.5,.35,.25],[.5,.35,.75],[.5,.75,.5],...faces]){
   const aim=b.position.offset(x,y,z), delta=aim.minus(eye), d=eye.distanceTo(aim);
   if(d>reach+.8||d<.001)continue;
   const hit=bot.world.raycast(eye,delta.scaled(1/d),Math.min(reach,d+.02));
   if(!same(hit?.position,b.position)||!hit.intersect||!FACE[hit.face])continue;
   const dist=eye.distanceTo(hit.intersect),v=hit.intersect.minus(eye);if(dist>reach||dist<.001||v.x*delta.x+v.y*delta.y+v.z*delta.z<=0)continue;
   if(!best||dist<best.distance)best={block:b,direction:new Vec3(...FACE[hit.face]),cursor:hit.intersect.minus(b.position),distance:dist};
  }
 }
 return best;
}
function empty(b){return !!b&&(Array.isArray(b.shapes)?b.shapes.length===0:b.boundingBox==='empty')&&!/water|lava|fire|powder_snow/.test(b.name);}
// Something to stand on: a full block, or a slab, stair, chest, path block... whose top
// covers the middle of the block at least half way up.
function floor(b){return !!b&&!/lava|fire|magma|cactus|powder_snow|campfire/.test(b.name)&&(Array.isArray(b.shapes)?b.shapes.some(s=>s[4]>=.5&&s[0]<=.5&&s[3]>=.5&&s[2]<=.5&&s[5]>=.5):b.boundingBox==='block');}
// Room for the feet: air, or a thin layer you stand on top of (carpet, snow layer, moss carpet).
function feet(b){return empty(b)||(!!b&&Array.isArray(b.shapes)&&b.shapes.length>0&&b.shapes.every(s=>s[4]<=.2)&&!/water|lava|fire|powder_snow/.test(b.name));}
// Another player or bot standing there: the storage bot can't stand in the same spot.
function occupiedBy(bot,p){
 for(const e of Object.values(bot.entities||{})){
  if(!e||e===bot.entity||e.type!=='player'||!e.position)continue;
  const q=e.position;if(Math.abs(q.x-(p.x+.5))<.9&&Math.abs(q.z-(p.z+.5))<.9&&q.y>p.y-1.8&&q.y<p.y+1.8)return e.username||e.name||'a player';
 }
 return null;
}
// Why no spot works, for the error message: what is next to each side of the chest, how
// many spots have room to stand, how many of those can see the chest, who is in the way.
function blockedReason(bot,blocks){
 const sides=[];for(const b of blocks)for(const [n,[x,y,z]] of [['above',[0,1,0]],['north',[0,0,-1]],['south',[0,0,1]],['west',[-1,0,0]],['east',[1,0,0]]]){const q=bot.blockAt(b.position.offset(x,y,z));if(q&&!blocks.some(o=>same(o.position,q.position)))sides.push(`${n}: ${q.name}`);}
 let room=0,seen=0;const people=new Set();
 for(const b of blocks)for(let dy=-4;dy<=2;dy++)for(let dx=-4;dx<=4;dx++)for(let dz=-4;dz<=4;dz++){
  const p=b.position.offset(dx,dy,dz);if(p.y<storageMinY)continue;
  if(!feet(bot.blockAt(p))||!empty(bot.blockAt(p.offset(0,1,0)))||!floor(bot.blockAt(p.offset(0,-1,0))))continue;
  room++;if(visibleHit(bot,p.offset(.5,0,.5),blocks)){seen++;const who=occupiedBy(bot,p);if(who)people.add(who);}
 }
 return `No unobstructed standing position: ${room} spots within 4 blocks have room to stand, ${seen} of them can see the chest${people.size?` (${[...people].slice(0,5).join(', ')}${people.size>5?` and ${people.size-5} more`:''} ${people.size>1?'are':'is'} standing in them)`:''}. Next to the chest: ${[...new Set(sides)].join(', ')}`;
}
function standingCandidates(bot,blocks){
 const seen=new Set(),out=[];for(const b of blocks){for(let dy=-4;dy<=2;dy++)for(let dx=-4;dx<=4;dx++)for(let dz=-4;dz<=4;dz++){
  const p=b.position.offset(dx,dy,dz), k=key(p);if(seen.has(k)||p.y<storageMinY)continue;seen.add(k);
  const f=bot.blockAt(p);if(!feet(f)||!empty(bot.blockAt(p.offset(0,1,0)))||!floor(bot.blockAt(p.offset(0,-1,0))))continue;
  const center=p.offset(.5,0,.5);if(visibleHit(bot,center,blocks)&&!occupiedBy(bot,p))out.push(p);
 }}
 return out.sort((a,b)=>bot.entity.position.distanceTo(a.offset(.5,0,.5))-bot.entity.position.distanceTo(b.offset(.5,0,.5)));
}
// Walk to the middle of block p (a short, careful step) and stop.
async function center(bot,p){
 const c=p.offset(.5,0,.5);
 try{
  for(let t=0;t<20;t++){
   const me=bot.entity.position,dx=c.x-me.x,dz=c.z-me.z;if(Math.hypot(dx,dz)<.15)break;
   await bot.look(Math.atan2(-dx,-dz),0,true);bot.setControlState('sneak',true);bot.setControlState('forward',true);
   await require('../host/cancellation').sleep(50);
  }
 }catch(e){if(e instanceof require('../host/cancellation').CancelledError)throw e;}finally{try{bot.clearControlStates();}catch{}}
 await require('../host/cancellation').sleep(150);
}
// An open side (air next to it) of the container whose middle is within reach of the eyes.
function reachHit(bot,blocks){
 const eye=bot.entity.position.offset(0,bot.entity.eyeHeight||1.62,0);let best=null;
 for(const b of blocks)for(const [x,y,z] of FACE){
  const q=bot.blockAt(b.position.offset(x,y,z));if(!(empty(q)||feet(q))||blocks.some(o=>same(o.position,q?.position)))continue;
  const cursor=new Vec3(.5+.5*x,y===1?.875:y===-1?0:.5,.5+.5*z),aim=b.position.offset(cursor.x,cursor.y,cursor.z),d=eye.distanceTo(aim);
  // The eyes must be on the open side of that face.
  const side=(eye.x-aim.x)*x+(eye.y-aim.y)*y+(eye.z-aim.z)*z;
  if(d<=reach&&side>0&&(!best||d<best.distance))best={block:b,direction:new Vec3(x,y,z),cursor,distance:d};
 }
 return best;
}
const CHUNK_NEAR=96,CHUNK_WAIT={tries:20,ms:250};
async function approach(bot,chest,again=false){
 if(chest.y<storageMinY)throw Error(`Container excluded below Y ${storageMinY}`);
 cancel.activity('Checking chest access',{target:label(chest)});
 await ready(bot);require('../config/speed').applyMovement(bot);cancel.navigationCheck();const p=new Vec3(chest.x,chest.y,chest.z);
 const info={chestId:chest.id,name:label(chest),role:chest.role,position:key(p)};
 log('info','Accessing container',info);
 // 1.28.1: right after joining or a teleport the chunks close by are still on their way. Give them a
 // moment before walking, and let a failed walk end in the error below, which names the chest.
 if(!bot.blockAt(p)&&Math.hypot(bot.entity.position.x-p.x,bot.entity.position.z-p.z)<=CHUNK_NEAR)for(let k=0;k<CHUNK_WAIT.tries&&!bot.blockAt(p);k++)await cancel.sleep(CHUNK_WAIT.ms);
 let walk='';
 if(!bot.blockAt(p))try{await navigate(bot,new goals.GoalNear(p.x,p.y,p.z,4),{attempts:1,description:`load ${label(chest)} at ${key(p)}`});}catch(e){if(e instanceof cancel.CancelledError||require('../host/connection').getBot()!==bot)throw e;walk=`; last walk: ${e.message}`;}
 const targets=()=>halves(bot,p);
 // 1.24.3: an unloaded chunk is "too far", not "no container" (the chest may well be there).
 if(!bot.blockAt(p)){const e=Error(`${label(chest)} at ${key(p)} is too far away to load (the bot is at ${key(bot.entity.position.floored())}${walk})`);e.code='TOO_FAR';throw e;}
 if(!targets().length)throw Error(`No supported container at ${key(p)}`);
 const current=()=>visibleHit(bot,bot.entity.position,targets());
 let hit=current();if(hit)return hit;
 let remembered=cache.get(bot);if(!remembered){remembered=new Map();cache.set(bot,remembered);}
 const ck=`${bot.game?.dimension||''}:${key(p)}`;
 const candidates=standingCandidates(bot,targets());const prior=remembered.get(ck);
 if(prior)candidates.sort((a,b)=>Number(same(b,prior))-Number(same(a,prior)));
 // Try groups of distinct standing positions, not the same unreachable radius goal.
 let last='No unobstructed standing position',lastSpot=null;
 for(let attempt=0;attempt<3&&candidates.length;attempt++){
  cancel.navigationCheck();const group=candidates.splice(0,12);
  const goal=new goals.GoalCompositeAny(group.map(a=>new goals.GoalBlock(a.x,a.y,a.z)));
  try{await navigate(bot,goal,{attempts:1,description:`${label(chest)} at ${key(p)} (${group.length} approaches)`,accept:()=>!!current()});}catch(e){if(e instanceof cancel.CancelledError||require('../host/connection').getBot()!==bot)throw e;last=e.message;}
  cancel.navigationCheck();hit=current();if(hit){remembered.set(ck,bot.entity.position.floored());return hit;}
  // Arrived in a spot that sees the chest from its middle, but not from where the bot
  // stopped: step to the middle of that block and look again.
  const here=group.find(a=>Math.floor(bot.entity.position.x)===a.x&&Math.floor(bot.entity.position.z)===a.z&&Math.abs(bot.entity.position.y-a.y)<1.2);
  if(here){await center(bot,here);hit=current();if(hit){remembered.set(ck,here);return hit;}lastSpot=here;}
 }
 // Partial blocks (slabs, stairs) may not have been included in the conservative
 // standing-position filter. Use the native reach/visibility goal as a fallback.
 if(typeof goals.GoalLookAtBlock==='function'){
  try{const options={reach,entityHeight:bot.entity.eyeHeight||1.62};await navigate(bot,new goals.GoalCompositeAny(targets().map(b=>new goals.GoalLookAtBlock(b.position,bot.world,options))),{attempts:1,description:`alternate approach to ${label(chest)}`,accept:()=>!!current()});}catch(e){if(e instanceof cancel.CancelledError||require('../host/connection').getBot()!==bot)throw e;last=e.message;}
  cancel.navigationCheck();hit=current();if(hit){remembered.set(ck,bot.entity.position.floored());return hit;}
 }
 // Last resort: an open side of the chest within reach. The server allows the click
 // without a clear view of it (a player's own client opens such chests).
 hit=reachHit(bot,targets());if(hit){log('warn','Opening a container without a clear line of sight to it',{chestId:chest.id,name:label(chest),face:key(hit.direction),distance:hit.distance.toFixed(2)});return hit;}
 // 1.29.5: free spots see the chest and there is no way to them: the bot is shut in (or the chest is).
 // What surrounds the chest doesn't matter then, and made every chest a problem of its own in the reports.
 const shutIn=/no path/i.test(last)&&standingCandidates(bot,targets()).length>0;
 if(shutIn){
  if(!again&&await require('./go-home').wayBackIn(bot,ck))return approach(bot,chest,true);
  log('info','No way to the container',{chestId:chest.id,name:label(chest),reason:blockedReason(bot,targets())});last=`the bot finds no way there from ${key(bot.entity.position.floored())}. Is it shut in, or is a door or wall in between?`;}
 else if(last==='No unobstructed standing position'||!candidates.length)try{last=blockedReason(bot,targets())+(last!=='No unobstructed standing position'?`; last walk: ${last}`:'')+`; the bot ended at ${key(bot.entity.position.floored())}${lastSpot?` (in the spot ${key(lastSpot)})`:''}`;}catch{}
 throw Error(`Cannot access ${label(chest)} (#${chest.id??'?'}, ${chest.role||'unknown role'}, ${key(p)}): ${last}`);
}
// Both halves of a double chest open the same inventory. If the other half has its
// own row in the chest list, fold it into this one so items aren't counted twice.
function foldDouble(bot,chest){
 if(chest.id==null)return 0;
 try{const p=new Vec3(chest.x,chest.y,chest.z);const others=halves(bot,p).map(b=>b.position).filter(q=>!same(q,p));
  return others.length?require('../storage/chest-registry').mergeInto(chest.id,others):0;}catch{return 0;}
}
const OPEN_TRIES=3,OPEN_WAIT_MS=8000,LID_WAIT_MS=2500;
// 1.29.14: how long to wait for a paused server to deal with a click before clicking again.
const answerWait={ms:20000};
// True once the server has dealt with everything sent so far. It handles the bot's packets in order, so
// a chest an earlier click opened is open here by then, or that click opened nothing. False: no answer.
async function dealtWith(bot,ms){
 try{
  const a=require('../host/bridge').get().lib.answers;if(!a.can(bot)||a.of(bot._client).off)return false;
  return await cancel.bounded(()=>require('../storage/transfer').statsBarrier(bot,ms),ms+1000,'No answer from the server');
 }catch(e){if(e instanceof cancel.CancelledError)throw e;return false;}
}
const ours=new WeakSet();   // windows open() handed out
// Lease key of a container (storage 1.24.0): both halves of a double chest share one.
function leaseKey(bot,chest){const p=new Vec3(chest.x,chest.y,chest.z);let c=p;try{c=canonical(bot,p);}catch{}return `${bot.game?.dimension||''}:${key(c)}`;}
async function open(bot,chest){
 const leases=require('../storage/leases'),lk=leaseKey(bot,chest);
 try{
  const w=await openLeased(bot,chest,lk);
  ours.add(w);leases.bind(bot,lk,w);require('./go-home').reached(bot);shutChests.fine(chest);return w;
 }catch(e){leases.release(bot,lk);if(/did not open|^Cannot access|^No supported container/.test(e.message)&&require('../host/connection').getBot()===bot)shutChests.note(chest,e.message);throw e;}
}
async function openLeased(bot,chest,lk){
 if(chest.role==='ignore'||chest.enabled===0)throw Error('Container is ignored or excluded');
 // 1.29.14: a window that came late, from a click nobody waited for any more.
 if(bot.currentWindow&&!ours.has(bot.currentWindow)&&!bot.currentWindow.selectedItem&&!bot.inventory?.selectedItem){
  log('info','Closing a window that opened late, before opening the next chest');
  const late=require('../automation/leftover-window').closable(bot,bot.currentWindow);
  await cancel.bounded(()=>late.close(),5000,'Container close timed out');
 }
 if(bot.currentWindow||bot.inventory?.selectedItem)throw Error('An inventory window or cursor is already active; reconcile first');
 let hit=await approach(bot,chest);cancel.navigationCheck();
 foldDouble(bot,chest);
 // Stop and settle before using the live ray; pathfinder can resolve while the
 // player still has a little velocity. Recheck after arrival, not a cached ray.
 await ready(bot);const p=new Vec3(chest.x,chest.y,chest.z);
 hit=visibleHit(bot,bot.entity.position,halves(bot,p))||await approach(bot,chest);
 cancel.navigationCheck();
 // Several storage bots: one bot in a chest at a time. Wait here, next to it, for the other bot.
 const leases=require('../storage/leases');
 if(!leases.tryAcquire(bot,lk)){await leases.acquire(bot,lk,{what:label(chest)});await ready(bot);hit=visibleHit(bot,bot.entity.position,halves(bot,p))||await approach(bot,chest);cancel.navigationCheck();}
 cancel.activity('Selecting safe held item');
 await require('./safe-hand').select(bot);
 cancel.navigationCheck();
 // Use the actual raycast hit face and fractional cursor, not Mineflayer's default top face.
 log('info','Opening visible container face',{chestId:chest.id,name:label(chest),role:chest.role,block:key(hit.block.position),distance:hit.distance.toFixed(2),face:key(hit.direction)});
 // Look at the spot about to be clicked, like a player would (up or down as needed).
 try{const look=require('./human-look');look.install(bot);if(require('../config/speed').profile().glance)await look.glance(bot,hit.block.position.offset(hit.cursor.x,hit.cursor.y,hit.cursor.z));}catch(e){if(e instanceof cancel.CancelledError)throw e;}
 cancel.navigationCheck();
 try{require('../storage/chest-registry').recordBlockType(chest.id,hit.block.name);}catch{}
 cancel.activity('Opening container',{target:label(chest)});
 // Watch what the server sends: Mineflayer only reports a container as open once it has
 // also read its contents (window_items). If that packet never arrives or can't be read,
 // the chest opens in game but never in the bot. Then ask the server to resend the whole
 // window (the same full-state request every click check uses), and record what came.
 try{require('./packet-errors').install(bot);}catch{}
 const c=bot._client,errors=[],seen=[];let packetOpened=null,resent=false,timer=null;
 const it=d=>!d?'empty':`${d.itemCount??'?'}x#${d.itemId??'?'}`;
 const onErr=e=>errors.push(String(e?.message||e));
 const onPacket=(d,m)=>{const n=m?.name;if(!n||seen.length>=30)return;
  if(n==='open_window')seen.push(`open_window id${d.windowId} type${JSON.stringify(d.inventoryType)} ${JSON.stringify(d.windowTitle).slice(0,40)}`);
  else if(n==='window_items')seen.push(`window_items id${d.windowId} ${d.items?.length} slots (${d.items?.filter(x=>x?.itemCount>0).map(it).join(',').slice(0,120)}) cursor ${it(d.carriedItem)}`);
  else if(n==='set_slot'||n==='set_cursor_item'||n==='close_window'||n==='set_player_inventory'||n==='container_set_data'||n==='craft_progress_bar')seen.push(`${n} ${JSON.stringify(d).slice(0,80)}`);};
 const onOpen=p=>{packetOpened=p;clearTimeout(timer);timer=setTimeout(()=>{
  const w=bot.currentWindow;if(!w||w.id!==p.windowId||typeof bot._syncWindow!=='function')return;
  resent=true;log('warn',`${label(chest)} opened in game but its contents did not arrive; asking the server to send them again`,{chestId:chest.id,windowId:w.id});
  Promise.resolve().then(()=>bot._syncWindow(w)).catch(()=>{});},2500);};
 bot.on?.('error',onErr);c?.on?.('packet',onPacket);c?.on?.('open_window',onOpen);
 try{
  // Storage 1.23.1 (the owner: "Container ... did not open" ended a Drop-Off sort): when the server
  // sends nothing back at all, the click was ignored (lag, just joined, anticheat). Aim again
  // and click again, up to OPEN_TRIES; only the last try resets the session when it times out.
  // 1.29.14: clicks the server may still answer (it never said it had dealt with them).
  // 1.29.16: a chest with a whole block on its lid gets one click, no more. And when the server has dealt
  // with every click, the connection is fine and it is the chest that stays shut: starting the session anew
  // then only ended the scan it happened in, every time at the same chest.
  let open=0,answered=false;const over=shutChests.lid(q=>bot.blockAt(q),halves(bot,p)),tries=over?1:OPEN_TRIES;const closable=require('../automation/leftover-window').closable;
  for(let attempt=1;;attempt++){
   const last=attempt>=tries,again=last&&(over||answered),click=()=>bot.openContainer(hit.block,hit.direction,hit.cursor);
   const msg=`Container ${label(chest)} (#${chest.id}) did not open`+(over?`: ${over.name} stands on its lid at ${key(over.position)}. Take it away, or put a slab or glass there`:attempt>1?` (clicked ${attempt} times; ${answered?'the server got the clicks but keeps it shut. Is it locked, protected or claimed for another player?':'the server never answered)'}`+(answered?')':''):'');
   try{
    const w=last&&!again?await cancel.network(click,10000,msg,bot,{grace:0}):await cancel.bounded(click,over?LID_WAIT_MS:OPEN_WAIT_MS,msg);
    // This may be the answer to an earlier click, with one more window to come that replaces it.
    if(open&&await dealtWith(bot,answerWait.ms)&&bot.currentWindow)return closable(bot,bot.currentWindow);
    return w;
   }
   catch(e){
    if(again&&!(e instanceof cancel.CancelledError)&&!packetOpened){await dealtWith(bot,answerWait.ms);if(bot.currentWindow&&packetOpened)return closable(bot,bot.currentWindow);}
    if(last||e instanceof cancel.CancelledError||packetOpened||errors.length||require('./packet-errors').recent(bot).length)throw e;
    try{require('../config/speed').report('click-ignored','container open');}catch{}
    log('warn',`${label(chest)} did not open (no answer from the server); trying again`,{chestId:chest.id,attempt});
    // A server that stands still answers this click later. Clicking again now would open the chest
    // twice, and the second window would replace the first one in the middle of the work (or stay open
    // after it). So first ask whether it has dealt with the click; the chest stays this bot's meanwhile.
    const keep=setInterval(()=>{try{leases.tryAcquire(bot,lk);}catch{}},5000);
    try{answered=await dealtWith(bot,answerWait.ms);if(!answered)open++;}finally{clearInterval(keep);}
    await cancel.sleep(require('../config/speed').delay('window',600*attempt,300));
    // A late answer to the earlier click: that is the chest it clicked.
    for(let k=0;k<10&&packetOpened&&!bot.currentWindow;k++)await cancel.sleep(200);
    if(bot.currentWindow&&packetOpened)return closable(bot,bot.currentWindow);
    if(packetOpened)throw e;
    cancel.navigationCheck();
    hit=visibleHit(bot,bot.entity.position,halves(bot,p))||await approach(bot,chest);
    await require('./safe-hand').select(bot);cancel.navigationCheck();
    try{const look=require('./human-look');await look.glance(bot,hit.block.position.offset(hit.cursor.x,hit.cursor.y,hit.cursor.z));}catch(g){if(g instanceof cancel.CancelledError)throw g;}
   }
  }
 }
 catch(e){
  if(e instanceof cancel.CancelledError||(!packetOpened&&!errors.length&&!require('./packet-errors').recent(bot).length))throw e;
  const dropped=(()=>{try{return require('./packet-errors').recent(bot);}catch{return [];}})();
  const parse=dropped.length?`a packet could not be decoded and was dropped: ${dropped.at(-1).message}; bytes ${dropped.at(-1).hex.slice(0,600)}`:(errors.find(m=>/parse|read|decode/i.test(m))||errors.at(-1));
  const trace=`${seen.join(' | ')||'no window packets'}; bot window ${bot.currentWindow?`id${bot.currentWindow.id} ${bot.currentWindow.type} ${bot.currentWindow.slots?.length} slots`:'none'}${resent?'; asked for a resend':''}; bot version ${bot.version}`;
  log('warn',`${label(chest)} opened in game, but the bot could not read its contents`,{chestId:chest.id,error:parse||null,packets:trace});
  throw Error(`Container ${label(chest)} (#${chest.id}) opened, but the bot could not read what is inside${parse?` (${parse.slice(0,900)})`:''}. Server packets: ${trace.slice(0,900)}`);
 }finally{clearTimeout(timer);bot.removeListener?.('error',onErr);c?.removeListener?.('packet',onPacket);c?.removeListener?.('open_window',onOpen);}
}
module.exports={leaseKey,open,approach,halves,canonical,visibleHit,standingCandidates,foldDouble,occupiedBy,blockedReason,reachHit,_chunkWait:CHUNK_WAIT,_answerWait:answerWait};
