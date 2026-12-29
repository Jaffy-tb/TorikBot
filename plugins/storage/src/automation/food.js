const holds=require('../storage/holds');
const db=require('../host/database');
const registry=require('../storage/chest-registry');
const index=require('../storage/inventory-index');
const {openChest}=require('../bot/chest-interaction');
const {moveSlots,fp,playerSlots,canCloseWindow,closeWindow}=require('../storage/transfer');
const {readChestName}=require('../storage/chest-name');
const {log}=require('../host/logger');
const policy=require('./food-policy');
const cancellation=require('../host/cancellation');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const key='auto_eat_settings';
let status={phase:'idle',message:'Waiting for hunger check'};
// When each storage bot may try to get food again after a failed try (1.24.0: per bot).
let retries=new WeakMap();
const retryAt=bot=>(bot&&retries.get(bot))||0;
const setRetry=(bot,t)=>{if(bot)retries.set(bot,t);};
// With the Auto eat plugin (Utility -> Auto eat) its rules and per-bot switch apply to the
// storage bot too; this plugin's own food settings are only used without it.
function ownSettings(){const row=db.prepare('SELECT value FROM settings WHERE key=?').get(key);return row?policy.validate(JSON.parse(row.value)):{...policy.defaults,exclusions:[...policy.defaults.exclusions]};}
function getSettings(){const ae=require('../host/bridge').shared().autoeat;if(typeof ae?.storageSettings==='function'){try{const id=require('../host/connection').id?.();const s=id==null?ae.storageSettings():ae.storageSettings(id);if(s&&typeof s.enabled==='boolean')return {...s,autoeat:true};}catch(e){log('warn','Auto eat settings unavailable; using the storage food settings',{error:e.message});}}return ownSettings();}
function setSettings(input){const next=policy.validate(input);db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key,JSON.stringify(next));retries=new WeakMap();phase(next.enabled?'idle':'disabled',next.enabled?'Food settings updated':'Auto-eat disabled');return next;}
function getStatus(){return {...status};}
function phase(name,message){status={phase:name,message,at:new Date().toISOString()};if(['restocking','eating','waiting'].includes(name))cancellation.activity('Food: '+message);}
function connected(bot){return require('../host/connection').getBot()===bot && !!bot?.entity && bot.health!==0;}
function hold(){return holds.get();}
function needs(bot,config=getSettings()){return config.enabled && connected(bot) && Number.isFinite(bot.food) && bot.food<=config.threshold && bot.game?.gameMode!=='creative' && bot.game?.gameMode!=='spectator';}
function eligible(bot,items){const cfg=getSettings();return policy.choices(items,bot.registry?.foodsByName||{},cfg).filter(i=>require('../bot/safe-hand').plainFood(bot,i,cfg));}
function canRun(bot){return needs(bot) && !hold() && Date.now()>=retryAt(bot);}
function snapshot(chest,w){return db.transaction(()=>{const row=registry.recordDetectedName(chest.id,readChestName(w.title));index.replaceChestContents(chest.id,w.containerItems());registry.updateScan(chest.id);return row;})();}
// hand: getting the food the bot holds while opening chests. That works even with auto-eat
// off, and from any Storage chest the bot knows has food (the owner's rule).
async function restock(bot,{hand=false}={}){
 const p=bot.entity.position;
 const config=hand?{...getSettings(),enabled:true,useStorage:true}:getSettings();
 const candidates=registry.list().filter(c=>c.enabled && (c.role==='food'||(config.useStorage&&c.role==='storage'&&c.last_scanned_at&&db.prepare('SELECT item_name FROM chest_contents WHERE chest_id=?').all(c.id).some(i=>bot.registry?.foodsByName?.[i.item_name]?.foodPoints>0&&!config.exclusions.includes(i.item_name))))).sort((a,b)=>Number(b.role==='food')-Number(a.role==='food')||Math.hypot(a.x-p.x,a.y-p.y,a.z-p.z)-Math.hypot(b.x-p.x,b.y-p.y,b.z-p.z));
 for(const chest of candidates){
  cancellation.check();
  if(!connected(bot)||!(hand||getSettings().enabled)||hold())return false;
  let w;
  try{
   phase('restocking',`Getting food from ${chest.detected_name||chest.name}`);
   w=await openChest(bot,chest);
   const updated=snapshot(chest,w);
   const cfg=hand?config:getSettings();
   if(!cfg.enabled||!(updated.role==='food'||(cfg.useStorage&&updated.role==='storage')))continue;
   const item=eligible(bot,w.containerItems())[0];if(!item)continue;
   const slot=playerSlots(w).find(s=>!w.slots[s]);if(slot===undefined)throw Error('Bot needs an empty inventory slot for food');
   const fingerprint=fp(item), amount=Math.min(Math.max(1,Math.min(64,config.carry||16)),item.count), before=w.containerItems().filter(i=>fp(i)===fingerprint).reduce((n,i)=>n+i.count,0);
   // A durable hold is written before the first click. Never retry an ambiguous withdrawal.
   holds.set(JSON.stringify({kind:'food_restock',source:chest.id,fingerprint,amount}));
   db.prepare('UPDATE chests SET last_scanned_at=NULL WHERE id=?').run(chest.id);
   await moveSlots(bot,w,item.slot,[slot],amount,fingerprint);
   const after=w.containerItems().filter(i=>fp(i)===fingerprint).reduce((n,i)=>n+i.count,0);
   if(before-after!==amount||fp(w.slots[slot])!==fingerprint||w.slots[slot].count!==amount)throw Error('Food withdrawal verification failed');
   snapshot(chest,w);
   await closeWindow(bot,w);w=null;
   holds.clear();
   log('info',`Restocked ${amount} ${item.name} from ${chest.detected_name||chest.name}`);return true;
  }catch(e){if(e instanceof cancellation.CancelledError)throw e;log('warn','Food chest unavailable',{chestId:chest.id,error:e.message});if(hold())throw e;}
  finally{if(w&&canCloseWindow(bot,w))await closeWindow(bot,w);}
 }
 return false;
}
async function eatOne(bot,item){
 if(bot.currentWindow)throw Error('Cannot eat with a container open');
 await cancellation.network(()=>bot.equip(item,'hand'),10000,'Food equip timed out',bot);
 if(!connected(bot)||!getSettings().enabled)return false;
 // Check the actual equipped stack again in case inventory changed while equipping.
 if(fp(bot.heldItem)!==fp(item)||!eligible(bot,[bot.heldItem]).length)throw Error('Equipped food did not match the allowed item');
 const before=bot.food;
 phase('eating',`Eating ${item.name}`);
 await cancellation.network(()=>bot.consume(),10000,'Food consumption timed out',bot);
 for(let i=0;i<20&&connected(bot)&&bot.food<=before;i++)await wait(100);
 if(!connected(bot)||bot.food<=before)throw Error('Server did not confirm increased hunger level');
 log('info',`Ate ${item.name}`,{before,after:bot.food});return true;
}
async function feed(bot){
 if(!needs(bot)||hold())return;
 try{
  if(bot.currentWindow||bot.inventory?.selectedItem)throw Error('Inventory is not safe for auto-eat');
  bot.pathfinder?.setGoal(null);bot.clearControlStates();
  log('info','Auto-eat: pausing storage work',{food:bot.food});
  for(let i=0;i<20&&connected(bot)&&getSettings().enabled&&bot.food<20;i++){
   cancellation.check();
   if(hold())throw Error('Transfer recovery required before eating');
   let item=eligible(bot,bot.inventory.items())[0];
   if(!item){if(!await restock(bot))throw Error('No allowed food available. Stock a Food chest or give the bot food.');item=eligible(bot,bot.inventory.items())[0];}
   if(!item)throw Error('Food restock did not produce an allowed item');
   if(!await eatOne(bot,item))break;
  }
  if(needs(bot))throw Error('Hunger still below configured threshold');
  setRetry(bot,0);phase('idle','Hunger satisfied; resuming storage work');log('info','Auto-eat complete; resuming storage work',{food:bot.food});
 }catch(e){if(e instanceof cancellation.CancelledError)throw e;setRetry(bot,Date.now()+30000);phase('waiting',e.message);log('warn','Auto-eat paused',{error:e.message});}
}
// Called only at boundaries where no open window or carried delivery stack exists.
// The queue retains ownership while this awaits; no parallel movement/food task.
async function checkpoint(bot,{allowUnavailable=false}={}){
 const cancellation=require('../host/cancellation');cancellation.check();
 const deadline=Date.now()+60000;
 while(needs(bot)){
  cancellation.check();
  if(hold()){if(allowUnavailable)break;throw Error('Transfer recovery required before auto-eat');}
  if(Date.now()>=retryAt(bot))await feed(bot);
  if(!needs(bot))break;
  if(allowUnavailable){cancellation.activity('Food unavailable; continuing read-only scan',{warning:status.message});break;}
  cancellation.activity('Waiting for food',{warning:status.message,retryAt:new Date(retryAt(bot)).toISOString()});
  if(Date.now()>=deadline)throw Error('Food unavailable after 60 seconds: '+status.message);
  await cancellation.sleep(1000);
 }
 if(!connected(bot))throw Error('Bot disconnected while checking hunger');
 if(!allowUnavailable)await ensureHandFood(bot);
 if(!getSettings().enabled)phase('disabled','Auto-eat disabled');
 else if(status.phase==='waiting'&&!needs(bot))phase('idle','Hunger satisfied; resuming storage work');
}
// The bot always opens chests with plain food in its hand: some of the server's custom
// items do something when used on a chest. Before any chest work: if the hotbar has no
// plain food, move some from the inventory into the hand, or fetch some (Food chest, then
// any Storage chest with food) while the bot still has room. Never throws: without food,
// an empty hotbar slot still works as a safe hand.
async function ensureHandFood(bot){
 try{
  if(!connected(bot)||hold()||bot.currentWindow)return false;
  const sh=require('../bot/safe-hand'),cfg=getSettings(),slots=bot.inventory?.slots||[];
  const plain=i=>i&&sh.plainFood(bot,i,cfg)&&!(cfg.exclusions||[]).includes(i.name);
  for(let q=0;q<9;q++)if(plain(slots[36+q]))return true;
  let item=(bot.inventory.items?.()||[]).find(plain);
  if(!item){
   log('info','No food to hold while opening chests; getting some');
   if(!(await restock(bot,{hand:true}))){log('warn','Could not find food for the bot to hold. Put plain food in a Food chest (or any Storage chest).');return false;}
   item=(bot.inventory.items?.()||[]).find(plain);if(!item)return false;
  }
  await cancellation.network(()=>bot.equip(item,'hand'),10000,'Food equip timed out',bot);
  log('info',`Holding ${item.name} for opening chests`);return true;
 }catch(e){if(e instanceof cancellation.CancelledError)throw e;log('warn','Could not put food in the bot\'s hand',{error:e.message});return false;}
}
async function idle(bot){if(canRun(bot))await feed(bot);}
module.exports={getSettings,setSettings,getStatus,checkpoint,idle,canRun,ensureHandFood};
