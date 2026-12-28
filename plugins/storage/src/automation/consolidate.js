// Sort storage chests (the owner's method):
//  - Every sorted chest has an internal label: the group it is for (categories.js).
//  - Take one unsorted chest (no label, or holding items that don't match its label)
//    and empty it: each item goes to a labeled chest of its group with room (the one
//    already holding that item or similarly named items first), else into an empty
//    chest, which is labeled for that group on first use.
//  - When that chest is done, move on to the next, until no unsorted chests are left.
//    An emptied unlabeled chest becomes a free chest for a later label.
//  - With no empty chest to start from, the unsorted chest that is mostly one group
//    is labeled where it stands, and only its other items move out.
const holds=require('../storage/holds');
const db=require('../host/database');
const registry=require('../storage/chest-registry');
const placement=require('../storage/placement');
const {category}=require('../storage/categories');
const {runBatch}=require('./batch-sort');
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const label=c=>c.detected_name||c.name;
const dist=(p,c)=>Math.hypot(c.x-p.x,c.y-p.y,c.z-p.z);
const hasRoom=d=>d.free==null||d.free>0;

// Unsorted chests and what has to come out of each. skip: chests left out of this run.
function planMoves(data,skip=new Set()){
 const layout=data.layout||new Map();
 const info=placement.describe({...data,layout,chests:data.chests.filter(c=>!skip.has(c.id))});const list=[...info.values()].filter(d=>d.scanned);
 const moves=[];
 for(const d of list){
  const give=new Set([...d.types.keys()].filter(n=>!d.owns.has(category(n))));
  if(give.size)moves.push({chest:d.chest,give,labeled:d.owns.size>0});
 }
 return {moves,layout,info,misplaced:list.reduce((n,d)=>n+d.misplaced,0),unscanned:[...info.values()].filter(d=>!d.scanned).length,
  labeled:list.filter(d=>d.owns.size).length,empty:list.filter(d=>d.empty&&!d.owns.size).length};
}

// Groups in these items with nowhere to go (no labeled chest with room, no empty chest):
// label an unsorted chest that is mostly that group where it stands.
function labelInPlace(planned,cats){
 if(planned.empty)return 0;
 const list=[...planned.info.values()].filter(d=>d.scanned);let n=0;
 for(const cat of cats){
  if(list.some(d=>d.owns.has(cat)&&hasRoom(d)))continue;
  const pick=list.filter(d=>!d.owns.size&&!d.empty&&d.owner===cat).sort((a,b)=>b.cats.get(cat)/(b.used||1)-a.cats.get(cat)/(a.used||1))[0];
  if(!pick)continue;
  planned.layout.set(pick.chest.id,new Map([[cat,null]]));pick.owns=new Set([cat]);n++;
  log('info',`Sort storage chests: no empty chest free, so ${label(pick.chest)} is labeled ${cat} where it stands`);
 }
 if(n)placement.saveLayout(planned.layout);
 return n;
}

// After a failed trip: get the bot back to a clean state (no open chest, nothing on the
// cursor, nothing carried) so sorting can go on. Uses the normal checked recovery.
async function settle(conn,report){
 const recovery=require('./sort-recovery'),transfer=require('../storage/transfer');
 let bot=conn.getBot();
 if(recovery.hold())await recovery.recoverAndUnload(bot,report);
 bot=conn.getBot();
 if(bot?.currentWindow||bot?.inventory?.selectedItem){
  const w=bot.currentWindow;
  if(w&&transfer.canCloseWindow(bot,w))await transfer.closeWindow(bot,w);
  else{
   // Something is on the cursor with no journal to say what: let Minecraft put it back
   // in the inventory by reconnecting, then carry on.
   log('warn','Sort storage chests: reconnecting to clear an open chest or cursor item');
   conn.resetSession?.(bot,'Clearing an open chest or cursor item before sorting on');
   bot=await recovery.waitForFreshSession(conn,bot,report);
  }
 }
 bot=conn.getBot();
 if(require('./self-sort').hasCargo(bot))await require('./self-sort').sortOwnInventory(bot,report);
 return conn.getBot();
}

async function consolidateStorage(payload,task,report=()=>{},load=placement.defaultLoad,scan=c=>require('../storage/chest-scanner').scanOne(c)){
 try{require('./sorting-engine').clearNoRoom();}catch{}
 const conn=require('../host/connection');let bot=conn.getBot();
 const online=()=>{cancel.check();if(!bot?.entity||conn.getBot()!==bot)throw Error('Bot disconnected while sorting Storage');if(holds.get())throw Error('Transfer recovery required; reconcile before retrying');};
 online();
 // The owner (2026-12-16): the dumpchest comes first. Stop between chests when a Drop-Off sort is
 // waiting (a plain Drop-Off check: after 2 minutes); the task queue starts this sort again after it (paused:true).
 const startedAt=Date.now(),yieldTo=typeof payload?.yieldTo==='function'?payload.yieldTo:()=>false;
 let paused=false;const pause=()=>{if(!paused&&yieldTo(Date.now()-startedAt))paused=true;return paused;};
 // 1. Up-to-date contents first.
 const stale=registry.list().filter(c=>c.enabled&&c.role==='storage'&&(!c.last_scanned_at||!c.slot_count));
 let scanned=0;
 // Chests the bot can't get to are left out of this run and listed at the end.
 const unreachable=new Map();
 const access=e=>/Cannot access|No supported container|excluded below Y|could not reach|No path/i.test(e?.message||'');
 while(stale.length&&!pause()){
  online();stale.sort((a,b)=>dist(bot.entity.position,a)-dist(bot.entity.position,b));const c=stale.shift();
  report({phase:'consolidate',stage:`looking inside ${label(c)} before sorting`,current:label(c),done:scanned,total:scanned+stale.length+1});
  try{await scan(c);scanned++;}catch(e){if(e instanceof cancel.CancelledError)throw e;if(access(e))unreachable.set(c.id,{name:label(c),error:e.message});log('warn',`Sort storage chests: could not look inside ${label(c)}`,{error:e.message});}
 }
 // Chests labeled for several groups only because Storage ran out of room last time get
 // another chance now (maybe there are new empty chests).
 {const l=placement.loadLayout();if(l){let n=0;for(const [id,m] of l)if(m.size>1){l.delete(id);n++;}if(n){placement.saveLayout(l);log('info',`Sort storage chests: rechecking ${n} chest(s) that held more than one group`);}}}
 const start=planMoves(load());
 log('info',`Sort storage chests: ${start.moves.length} unsorted chest(s), ${start.labeled} labeled, ${start.empty} empty`);
 // 2. One chest at a time until none is unsorted.
 const stuck=new Set();let moved=0,batches=0,current=null,best=Infinity,noGain=0,recoveries=0,failedInARow=0,shared=0;
 try{
 for(let trip=0;trip<500&&!paused;trip++){
  online();
  if(pause())break;
  let planned=planMoves(load(),new Set(unreachable.keys()));
  if(planned.misplaced<best){best=planned.misplaced;noGain=0;}else if(++noGain>=8){log('warn','Sort storage chests: no progress in the last 8 trips; stopping');break;}
  let todo=planned.moves.filter(m=>!stuck.has(m.chest.id));
  if(!todo.length)break;
  // Keep going on the chest being emptied; otherwise the nearest unsorted chest.
  let move=todo.find(m=>m.chest.id===current);
  if(!move){move=todo.sort((a,b)=>dist(bot.entity.position,a.chest)-dist(bot.entity.position,b.chest))[0];current=move.chest.id;}
  if(labelInPlace(planned,[...new Set([...move.give].map(category))])){continue;}
  const chest=registry.list().find(c=>c.id===move.chest.id);
  if(!chest?.enabled||chest.role!=='storage'){stuck.add(move.chest.id);continue;}
  const update=p=>report({phase:'consolidate',current:label(chest),done:moved+(p.moved||0),moved:moved+(p.moved||0),total:null,batches,...p});
  update({stage:move.labeled?`taking items that don't belong out of ${label(chest)}`:`emptying unsorted chest ${label(chest)}`});
  const labels=()=>placement.loadLayout()||new Map();
  let result;
  try{result=await runBatch(bot,chest,update,{
   pick:i=>move.give.has(i.name),sourceRole:'storage',waitMs:0,exclude:[...unreachable.keys()],
   consolidateFrom:{accepts:(e,d)=>d.owns.has(category(e.name)),allowEmpty:()=>true,swap:true},
   swap:(id,i)=>{const owns=labels().get(id);return !!owns&&!owns.has(category(i.name));}
  });}
  catch(e){
   // A hiccup mid-trip (an inventory slot changed, a click wasn't confirmed): check the
   // chests and the bot's inventory, put carried items away, then carry on sorting.
   // Can't get to this chest (blocked in, no place to stand): leave it out and go on.
   const b=conn.getBot();
   if(access(e)&&!require('./sort-recovery').hold()&&!b?.currentWindow&&!b?.inventory?.selectedItem){
    unreachable.set(chest.id,{name:label(chest),error:e.message});stuck.add(chest.id);current=null;
    log('warn',`Sort storage chests: can't reach ${label(chest)}, leaving it out of this run`,{error:e.message});
    continue;
   }
   // Give up only on 3 failed trips in a row (or 25 in one run).
   if(e instanceof cancel.CancelledError||cancel.requested()||++failedInARow>3||++recoveries>25)throw e;
   log('warn',`Sort storage chests: ${e.message}. Checking the chests and carrying on`);
   update({stage:'checking chests after a problem, then carrying on'});
   bot=await settle(conn,update);current=null;
   continue;
  }
  failedInARow=0;
  batches++;moved+=result.moved;
  for(const id of result.unreachable||[]){const c=registry.list().find(x=>x.id===id);if(c&&!unreachable.has(id)){unreachable.set(id,{name:label(c),error:'could not reach it to put items in'});log('warn',`Sort storage chests: can't reach ${label(c)}, leaving it out of this run`);}}
  if(result.moved)stuck.clear();
  else{stuck.add(move.chest.id);current=null;}
 }
 // Out of room: what is left stays put, and its chest is labeled for the groups it
 // holds, so every chest has a label and drop-offs know where those groups are.
 if(!paused){const p=planMoves(load(),new Set(unreachable.keys()));if(p.moves.length&&!p.empty){for(const m of p.moves){const own=p.layout.get(m.chest.id)||new Map();for(const n of m.give)own.set(category(n),null);p.layout.set(m.chest.id,own);shared++;}placement.saveLayout(p.layout);log('warn',`Sort storage chests: out of room, so ${shared} chest(s) are labeled for more than one group`);}}
 }finally{
  // Never leave a chest open with an empty cursor when the run ends.
  try{const b=conn.getBot(),t=require('../storage/transfer');if(b?.currentWindow&&t.canCloseWindow(b,b.currentWindow))await t.closeWindow(b,b.currentWindow);}catch{}
 }
 const end=planMoves(load(),new Set(unreachable.keys()));
 try{db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('storage_unreachable',?)").run(JSON.stringify([...unreachable].map(([id,v])=>({id,...v}))));}catch{}
 if(paused){const message=`Sort storage chests: paused after ${moved} items in ${batches} trip(s) to check the Drop-Off chest; it carries on after that`;log('info',message);report({phase:'consolidate',stage:'paused for the Drop-Off chest',moved,done:moved});return {moved,batches,scanned,paused:true,unreachable:[...unreachable.keys()],message};}
 const message=`Sort storage chests: ${moved} items moved in ${batches} trip(s); ${end.labeled} labeled chest(s)${shared?`; ${shared} of them hold more than one group because Storage is out of room (add empty chests and sort again)`:''}${end.moves.length?`; ${end.moves.length} chest(s) still unsorted (no free chest or room for their items)`:'; every chest is sorted'}${scanned?`; looked inside ${scanned} chest(s) first`:''}${end.unscanned?`; ${end.unscanned} chest(s) could not be scanned`:''}${unreachable.size?`; couldn't reach ${unreachable.size} chest(s), left them out: ${[...unreachable.values()].map(u=>u.name).join(', ')}`:''}`;
 log(end.moves.length||end.unscanned?'warn':'info',message);report({phase:'consolidate',stage:'finished',moved,done:moved});
 return {moved,batches,scanned,shared,unreachable:[...unreachable.keys()],left:end.moves.length,labeled:end.labeled,unscanned:end.unscanned,message};
}
module.exports={consolidateStorage,planMoves};
