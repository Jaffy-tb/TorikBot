// Sort loose player inventory independently of Dump chests. Only the main
// inventory and hotbar are cargo; equipped armor/offhand are not touched.
const holds=require('../storage/holds');
const db=require('../host/database');
const registry=require('../storage/chest-registry');
const placement=require('../storage/placement');
const {describeItem}=require('../storage/item-identity');
const {fp,playerCount,depositCargo,snapshot,invalidate,withWindow,assertWindow,recentChests}=require('../storage/transfer');
const policy=require('./food-policy');
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const hold=()=>holds.get();
const label=c=>c.detected_name||c.name;
const active=()=>registry.list().filter(c=>c.enabled&&c.role==='storage');
// only (optional Map fingerprint -> most to store): store just those items, up to that many
// (storage 1.22.0: the contents of a shulker box unpacked for another plugin's withdraw go back
// into Storage, the items that plugin already carries stay with the bot).
function inventoryPlan(bot,only=null){
 const items=(bot?.inventory?.items?.()||[]).filter(i=>i&&i.count>0&&(i.slot==null||(i.slot>=9&&i.slot<45))&&!mixedBox(bot,i));
 if(!items.length)return [];
 const food=require('./food').getSettings();const reserve=new Map();
 let remaining=food.enabled?(food.carry||16):0;
 // The food in the bot's hand always stays (it opens chests with it), auto-eat or not.
 const q=bot.quickBarSlot,held=Number.isInteger(q)?bot.inventory?.slots?.[36+q]:null;
 if(held&&require('../bot/safe-hand').plainFood(bot,held,food)){const f=fp(held);reserve.set(f,held.count);remaining=Math.max(0,remaining-held.count);}
 for(const i of policy.choices(items,bot.registry?.foodsByName||{},food).filter(i=>require('../bot/safe-hand').plainFood(bot,i,food))){
  const n=Math.min(remaining,i.count);if(!n)break;const f=fp(i);reserve.set(f,(reserve.get(f)||0)+n);remaining-=n;
 }
 const grouped=new Map();
 for(const i of items){const f=fp(i);if(!grouped.has(f))grouped.set(f,{...describeItem(i,bot.registry),count:0,baseline:0});grouped.get(f).count+=i.count;}
 const plan=[...grouped.values()].map(e=>({...e,baseline:reserve.get(e.fingerprint)||0,count:e.count-(reserve.get(e.fingerprint)||0)})).filter(e=>e.count>0);
 if(!only)return plan;
 return plan.filter(e=>only.has(e.fingerprint)).map(e=>{const n=Math.min(e.count,Math.max(0,only.get(e.fingerprint)||0));return {...e,baseline:e.baseline+e.count-n,count:n};}).filter(e=>e.count>0);
}
// Mixed filled shulker boxes never go into Storage: they go back to the Drop-Off chest.
function mixedBox(bot,i){try{return require('../storage/shulker-boxes').mixed(i,bot?.registry);}catch{return false;}}
const mixedHeld=bot=>(bot?.inventory?.items?.()||[]).filter(i=>i&&i.slot>=9&&i.slot<45&&mixedBox(bot,i));
function hasCargo(bot){return inventoryPlan(bot).length>0||mixedHeld(bot).length>0;}
async function returnMixedBoxes(bot,report){
 const n=mixedHeld(bot).length;if(!n||hold()||bot.currentWindow||bot.inventory?.selectedItem)return 0;
 try{const r=await require('../plugin/shared').depositToDropoff(bot,{keep:i=>!mixedBox(bot,i),report});
  if(r.stored)log('info',`Put ${r.stored} shulker box(es) with mixed items back into ${r.chest}: only single-item boxes are stored`);
  return r.stored;}
 catch(e){if(e instanceof cancel.CancelledError)throw e;log('warn','Could not put a mixed shulker box back into the Drop-Off chest',{error:e.message});return 0;}
}
function online(bot){if(!bot?.entity||require('../host/connection').getBot()!==bot)throw Error('Bot disconnected during inventory sorting');}
function persist(journal,phase,extra={}){holds.set(JSON.stringify({...journal,phase,...extra}));}
async function sortOwnInventory(bot,report=()=>{},{only:onlyItems=null}={}){
 cancel.check();online(bot);if(hold())throw Error('Transfer recovery required; inspect unresolved items first');
 if(bot.currentWindow||bot.inventory?.selectedItem)throw Error('Close the current container or reconcile the cursor first');
 await require('./food').ensureHandFood?.(bot);cancel.check();
 const cargo=inventoryPlan(bot,onlyItems), total=cargo.reduce((n,e)=>n+e.count,0);if(!total){if(!onlyItems)await returnMixedBoxes(bot,report);const left=mixedHeld(bot).length;return {moved:0,remaining:left,message:left?`${left} mixed shulker box(es) could not go back to the Drop-Off chest`:'Bot inventory already clear (food reserve excluded)'};}
 const journal={kind:'sort_batch',origin:'bot_inventory',source:null,affected:recentChests(bot).slice(),cargo,confirmedMoved:0,confirmedReturned:0,startedAt:Date.now()};
 const targets=active();if(!targets.length)throw Error('Cannot empty bot inventory: no enabled Storage chests above minimum Y');
 const count=()=>cargo.reduce((n,e)=>n+e.count,0);
 const route=placement.router();const want=()=>cargo.map(e=>({fingerprint:e.fingerprint,name:e.name,count:e.count}));
 let moved=0,wrote=false;
 const update=(stage,target)=>report({phase:'self_sort',stage,current:'Bot inventory',done:moved,total,moved,carried:count(),target});
 log('info',`Emptying bot inventory: ${total} items (food reserve and equipment excluded)`);
 try{
  for(let visits=0;count()&&!cancel.requested()&&visits<200;visits++){
   online(bot);const step=route.next(want(),bot.entity.position);if(!step)break;
   const dest=step.chest,only=new Set(step.fingerprints);let opened=false,reached=true;
    update('walking to Storage',label(dest));try{await cancel.critical(()=>withWindow(bot,dest,async w=>{
    opened=true;online(bot);assertWindow(bot,w);if(w.selectedItem)throw Error('Cursor holds an item');
    require('../storage/transfer').absorbExtra(w,cargo);
    if(require('../storage/transfer').shrinkMissing(w,cargo).length){journal.cargo=cargo;if(hold())persist(journal,JSON.parse(hold().value).phase||'verified');}
    for(const e of cargo)if(playerCount(w,e.fingerprint)!==e.baseline+e.count)throw Error(`Bot inventory changed: ${e.displayName}`);
    const actual=snapshot(dest,w,{allowRoleChange:true});if(actual.role!=='storage'||!actual.enabled)return;
    update('depositing',label(actual));
    const wasEmpty=!w.containerItems().length,areas=require('../storage/box-areas'),T=require('../storage/transfer');let boxRefused=false;
    for(const e of cargo){
     if(!e.count||!only.has(e.fingerprint)||cancel.requested())continue;
     const isBox=areas.isBox(e.name);if(isBox&&boxRefused)continue;
     // Do not journal an attempted click until we know there is compatible space.
     const item=w.slots.slice(w.inventoryStart,w.inventoryEnd).find(i=>fp(i)===e.fingerprint);
     if(!item||!require('../storage/transfer').room(w,e.fingerprint,item))continue;
     wrote=true;journal.destination=actual.id;journal.affected=[...new Set([...journal.affected,...recentChests(bot),actual.id])];persist(journal,'pending',{operation:'deposit',destination:actual.id,fingerprint:e.fingerprint,amount:e.count});invalidate(actual);
     const n=await depositCargo(bot,w,e.fingerprint,e.count,e.baseline,false,true,e);e.count-=n;moved+=n;journal.confirmedMoved=moved;const refusedBox=isBox&&e.count>0&&!cancel.requested()&&T.room(w,e.fingerprint,item)>0;if(n>0){placement.rememberHome(e.name,actual.id);if(wasEmpty)placement.labelChest(actual.id,e.name);}
     online(bot);assertWindow(bot,w);if(!w.selectedItem)require('../storage/transfer').absorbExtra(w,cargo);if(w.selectedItem||playerCount(w,e.fingerprint)!==e.baseline+e.count)throw Error('Bot inventory deposit verification failed');
     db.transaction(()=>{snapshot(actual,w);persist(journal,'verified');})();update('depositing',label(actual));
     if(refusedBox){boxRefused=true;areas.refused(actual);}else if(isBox&&n>0)areas.accepted(actual);   // 1.28.4
    }
   }));}catch(e){if(e instanceof cancel.CancelledError)throw e;if(opened||bot.currentWindow||bot.inventory?.selectedItem||require('../host/connection').getBot()!==bot)throw e;log('warn',`Cannot reach ${label(dest)} to empty bot inventory`,{error:e.message});reached=false;}
   if(reached)route.done(step,want());else route.unreachable(dest.id,want());
  }
  // All completed clicks were verified. Remaining items are still in the bot;
  // do not leave a recovery hold merely because all storage is full.
  if(wrote)holds.clear();
  if(!onlyItems&&!cancel.requested())await returnMixedBoxes(bot,report);
  const left=count()+mixedHeld(bot).reduce((n,i)=>n+i.count,0);
  const message=`Bot inventory: ${moved} items stored; ${left} remaining${left?' (no reachable compatible space or cancelled)':''}`;
  log(left?'warn':'info',message);update('finished');cancel.check();return {moved,remaining:left,message};
 }catch(e){if(wrote&&hold()){const raw=JSON.parse(hold().value);if(e instanceof cancel.CancelledError&&raw.phase==='verified'&&!bot.currentWindow&&!bot.inventory?.selectedItem)holds.clear();else persist(raw,'unknown',{error:e.message});}throw e;}
}
module.exports={inventoryPlan,hasCargo,sortOwnInventory,mixedHeld};
