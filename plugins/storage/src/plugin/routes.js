// Storage HTTP API. Mounted by core at /api, so paths match the rc.18 dashboard.
const holds=require('../storage/holds');
const conn = require('../host/connection');
const db = require('../host/database');
const tasks = require('../host/tasks');
const { log } = require('../host/logger');
const settings = require('../config/settings');
const registry = require('../storage/chest-registry');
const inventory = require('../storage/inventory-index');
const { reservedDeliveryQuantity } = require('../requests/reservations');
const { hold } = require('./tasks');

const httpError = (status, message) => Object.assign(new Error(message), { status });

function queueSort(dropoffChestId){
 if(conn.getState().status!=='online')throw Error('Bot must be online to sort Drop-Off chests');
 const chests=registry.list().filter(c=>c.enabled);
 const drops=chests.filter(c=>c.role==='dropoff');
 if(!drops.length)throw Error('Assign at least one enabled Drop-Off chest above minimum Y');
 if(!chests.some(c=>c.role==='storage'))throw Error('Assign at least one enabled Storage chest above minimum Y');
 const single=dropoffChestId!=null;
 if(single&&!drops.some(c=>c.id===Number(dropoffChestId)))throw Error('Invalid or excluded Drop-Off chest');
 const existing=tasks.active(['sort_dropoff','sort_dropoffs'])[0];
 if(existing)throw Error(`Sorting task #${existing.id} is already queued or running. Check Task Queue.`);
 const blocker=tasks.busy()?'Waiting for the current task or hunger check':tasks.blocker();
 const task=tasks.enqueue(single?'sort_dropoff':'sort_dropoffs',single?{dropoffChestId:Number(dropoffChestId)}:{});
 const message=`Queued sort #${task.id} for ${single?1:drops.length} Drop-Off chest(s)${blocker?'. '+blocker:''}`;
 log('info',message);return {task,message};
}

// Fields merged into core's /api/status and socket "status" payloads.
function status(){
 const food=require('../automation/food');
 // 1.24.0: every storage bot's unresolved transfer (helpers have their own journals).
 const names=new Map((require('../host/bridge').get().bots?.list?.()||[]).map(b=>[b.id,b.name]));
 const transferHolds=holds.all().map(h=>{const id=holds.ownerId(h);let kind=null;try{kind=JSON.parse(h.value).kind||null;}catch{}return {botId:id,name:names.get(id)||`bot ${id}`,kind,busy:!!tasks.busy(id)};}).filter(h=>!h.busy);
 return { totals: inventory.totals(), autoEat:food.getStatus(), transferHold:!tasks.busy()&&!!hold(), transferHolds, autoSortEnabled:settings.autoSort, autoEmptyInventory:settings.autoEmptyInventory, dropMonitorEnabled:settings.dropMonitor, dropoffsPaused:tasks.automationPaused(), dropBatchWaitMs:settings.dropBatchWaitMs };
}

// Dashboard commands "scan" and "sort".
const commands = {
 scan(){
  if (conn.getState().status !== "online") throw httpError(409, "The bot must be online and spawned in your base before scanning.");
  const task = tasks.enqueue("discover_scan", { radius: settings.defaultScanRadius });
  return { message: `Queued base discovery and chest scan task #${task.id} (radius ${settings.defaultScanRadius} blocks).` };
 },
 sort(){ return queueSort(); }
};

// ?bot=<id> (or body.bot): act on that storage helper's journal instead of the storage bot's (1.24.0).
function botParam(req){const id=Number(req.query?.bot??req.body?.bot);return Number.isInteger(id)&&id>0&&require('../host/bridge').get().bots?.isStorageBot?.(id)?id:null;}
const asReqBot=(req,fn)=>{const id=botParam(req);return id!=null&&typeof conn.runAs==='function'?conn.runAs(id,fn):fn();};
function mount(router){
 const food=require('../automation/food');
 const recovery=require('../automation/sort-recovery');
 router.post('/recovery/auto',(req,res)=>{try{const id=botParam(req);res.json(asReqBot(req,()=>{if(conn.getState().status!=='online')throw Error('Bot must be online');if(recovery.hold()?.kind!=='sort_batch'&&!recovery.hold()?.restarted)throw Error('No recoverable sorting hold');if(tasks.active('recover_sort').some(t=>t.pin==null?id==null:t.pin===id))throw Error('Recovery already queued');return id==null?tasks.enqueue('recover_sort',{}):tasks.enqueue('recover_sort',{},{botId:id});}));}catch(e){res.status(409).json({error:e.message});}});
 router.post('/inventory/empty',(req,res)=>{
  try{
   if(conn.getState().status!=='online')throw Error('Bot must be online');
   if(!registry.list().some(c=>c.enabled&&c.role==='storage'))throw Error('Assign at least one enabled Storage chest');
   if(tasks.active('sort_inventory').length)throw Error('Inventory emptying already queued or running');
   res.json(tasks.enqueue('sort_inventory',{}));
  }catch(e){res.status(409).json({error:e.message});}
 });
 router.get('/settings/food',(req,res)=>res.json({settings:food.getSettings(),status:food.getStatus()}));
 router.put('/settings/food',(req,res)=>{try{res.json({settings:food.setSettings(req.body),status:food.getStatus()});tasks.processQueue();}catch(e){res.status(400).json({error:e.message});}});
 // Food chest refill (1.25.0): keep the Food-role chests stocked from Storage.
 const foodChest=()=>require('../automation/food-chest');
 router.get('/food-chest',(req,res)=>{try{const bot=conn.getBot(),fc=foodChest(),names=fc.foodNames(bot);res.json({...fc.status(),chests:registry.list().filter(c=>c.enabled&&c.role==='food').map(c=>({id:c.id,name:c.detected_name||c.name,x:c.x,y:c.y,z:c.z,food:c.last_scanned_at&&names.length?fc.countIn(c.id,names):null})),task:tasks.active('stock_food_chest')[0]||null});}catch(e){res.status(500).json({error:e.message});}});
 router.put('/food-chest',(req,res)=>{try{const s=foodChest().setConfig(req.body||{});res.json({settings:s,message:s.enabled?`Food chest refill on: below ${s.min} food it is filled up to ${s.fill}`:'Food chest refill off'});}catch(e){res.status(400).json({error:e.message});}});
 router.post('/food-chest/run',(req,res)=>{try{if(conn.getState().status!=='online')throw Error('The storage bot must be online');const existing=tasks.active('stock_food_chest')[0];if(existing)throw Error(`Food chest refill #${existing.id} is already ${existing.status}`);const task=tasks.enqueue('stock_food_chest',{manual:true});res.json({task,message:`Queued food chest refill #${task.id}`});}catch(e){res.status(409).json({error:e.message});}});
 router.get("/chests", (req,res) => res.json(registry.list()));
 // 1.26.14: how often the kept chest list answered (hits) and how often it was built again.
 router.get("/chest-list-cache", (req,res) => res.json(registry._listStats()));
 router.post("/chests", (req,res) => {
  if(tasks.busy()) return res.status(409).json({error:"Wait for the active task before registering a chest"});
  const { name, x, y, z, role } = req.body || {};
  if (!name || ![x,y,z].every(v => Number.isInteger(Number(v)))) return res.status(400).json({ error: "Name and integer x/y/z coordinates are required" });
  try {
   res.json(registry.add({ name: String(name), x:Number(x), y:Number(y), z:Number(z), role: role || "storage" }));
  } catch (err) {
   res.status(400).json({ error: err.message });
  }
 });
 router.patch("/chests/:id", (req, res) => {
  try {
   if(tasks.busy()) throw new Error("Wait for active task before changing chest roles");
   res.json(registry.updateRole(Number(req.params.id), String(req.body?.role || "")));
  } catch (err) {
   res.status(400).json({ error: err.message });
  }
 });
 router.delete("/chests/:id", (req,res) => {
  if(tasks.busy()) return res.status(409).json({error:"Wait for the active task before removing a chest"});
  res.json({ removed: registry.remove(Number(req.params.id)) });
 });
 router.post("/chests/:id/scan", (req,res) => res.json(tasks.enqueue("scan_chest", { chestId:Number(req.params.id) })));
 router.post("/scan-all", (req,res) => {if(!registry.list().some(c=>c.enabled&&c.role!=="ignore"))return res.status(409).json({error:"No registered chests. Use Discover & Scan Base first."});const existing=tasks.active(['discover_scan','scan_all'])[0];if(existing)return res.status(409).json({error:`Scan #${existing.id} is already queued or running.`});res.json(tasks.enqueue("scan_all", {}));});
 router.post("/discover-scan", (req, res) => {
  const radius = Number(req.body?.radius ?? settings.defaultScanRadius);
  if (!Number.isInteger(radius) || radius < 8 || radius > 128) return res.status(400).json({ error: "Scan radius must be a whole number between 8 and 128 blocks." });
  if (conn.getState().status !== "online") return res.status(409).json({ error: "The bot must be online and spawned in your base before starting a discovery scan." });
  const existing=tasks.active(['discover_scan','scan_all'])[0];
  if(existing)return res.status(409).json({error:`Scan #${existing.id} is already queued or running. Cancel it first if needed.`});
  const task = tasks.enqueue("discover_scan", { radius });
  res.json({ ok: true, task, message: `Base discovery queued with a ${radius}-block radius.` });
 });
 router.get("/items", (req,res) => res.json(inventory.search(String(req.query.q || ""), req.query.page, req.query.pageSize)));
 router.get('/icons/:name',(req,res)=>{
  const icon=require('../storage/item-icons').resolveIcon(req.params.name,req.query.variant,typeof req.query.look==='string'?req.query.look:null);
  if(!icon){res.set('Cache-Control','no-store');res.set('X-Icon-Source','placeholder');return res.status(404).end();}
  res.set('X-Icon-Source',icon.source);
  // Pack art can change when the server sends a new pack: cache it for an hour only.
  if(icon.buffer){res.set('Cache-Control','public, max-age=3600');return res.type('png').send(icon.buffer);}
  res.sendFile(icon.file,{maxAge:icon.source==='custom'?0:icon.source==='pack'?'1h':'1d'});
 });
 router.get("/items/:fingerprint/locations", (req,res) => res.json(inventory.locations(req.params.fingerprint)));
 router.post('/dropoff/resume',(req,res)=>{tasks.resumeAutomation();res.json({ok:true});});
 router.get('/recovery',(req,res)=>res.json({hold:asReqBot(req,()=>hold()?.value) || null}));
 router.post('/recovery/clear',(req,res)=>{const id=botParam(req);if((id==null?tasks.busy():tasks.busy(id))||req.body?.confirmed!==true)return res.status(409).json({error:'Wait for tasks and confirm manual reconciliation'});try{asReqBot(req,()=>{const raw=hold();const j=raw?JSON.parse(raw.value):{};db.transaction(()=>{for(const id of [j.source,j.destination,...(j.affected||[])].filter(Number.isInteger))db.prepare('UPDATE chests SET last_scanned_at=NULL WHERE id=?').run(id);holds.clear();tasks.pauseAutomation();})();});res.json({ok:true});}catch(e){res.status(400).json({error:e.message});}});
 router.post("/requests", (req,res) => {
  const { fingerprint, quantity, destinationChestId } = req.body || {};
  if (!fingerprint || !destinationChestId) return res.status(400).json({ error: "fingerprint and destinationChestId are required" });
  if(!registry.list().some(c=>c.enabled&&c.id===Number(destinationChestId)&&['bringto','destination'].includes(c.role)))return res.status(400).json({error:'Choose an enabled Bring-To or Destination chest above minimum Y'});
  if(!Number.isSafeInteger(Number(quantity))||Number(quantity)<1)return res.status(400).json({error:'Quantity must be a positive integer'});
  const available=Math.max(0,inventory.locations(fingerprint).reduce((n,i)=>n+i.count,0)+inventory.boxes(fingerprint).reduce((n,b)=>n+b.count,0)-reservedDeliveryQuantity(fingerprint));
  if(available<Number(quantity))return res.status(409).json({error:`Only ${available} unreserved sorted items available; incoming Dump items are not yet requestable`});
  res.json(tasks.enqueue("deliver", { fingerprint, quantity, destinationChestId }));
 });
 // Trash & compacting page (storage 1.22.0).
 const compact=()=>require('../automation/compact');
 let upkeepCache=null;
 router.get('/storage-upkeep',(req,res)=>{
  try{
   const c=compact(),trash=c.trashConfig(),cfg=c.compactConfig(),SB=require('../storage/shulker-boxes');
   const tc=c.trashChest(trash);
   // 1.24.1: the plans and the box list only change with the index or the settings, so they are
   // worked out once per change, not on every refresh (this page froze TorikBot, the owner 2026-12-16).
   const sig=JSON.stringify([inventory.generation(),trash,cfg,c.holds()]);
   if(upkeepCache?.sig!==sig||Date.now()-upkeepCache.at>60000)upkeepCache={sig,at:Date.now(),pc:c.planCompact({cfg,trash}),trashPlan:c.planTrash(trash),boxes:null};
   const pc=upkeepCache.pc;
   const boxes=upkeepCache.boxes||(upkeepCache.boxes=inventory.allBoxes().map(b=>{let d=null;try{d=JSON.parse(b.item_json);}catch{}return {chest:b.name,chestId:b.chest_id,x:b.x,y:b.y,z:b.z,box:b.box_name,item:SB.groupLabel(b.group_key,d),name:d?.name,total:b.total,stacks:b.stacks,icon:d?require('../storage/item-icons').iconUrl(d.name,d.fingerprint,require('../storage/pack-icons').lookOf(d)):null};}));
   const chests=registry.list().filter(x=>x.enabled&&!['storage','dropoff','bringto','destination'].includes(x.role)).map(x=>({id:x.id,name:x.detected_name||x.name,role:x.role,x:x.x,y:x.y,z:x.z}));
   res.json({trash,compact:cfg,trashChest:tc?{id:tc.id,name:tc.detected_name||tc.name,x:tc.x,y:tc.y,z:tc.z}:null,chests,
    trashPlan:upkeepCache.trashPlan.map(p=>({id:p.rule.id,total:p.total,inBoxes:p.inBoxes,excess:p.excess})),
    compactPlan:pc.wanted.slice(0,40).map(g=>({key:g.key,label:g.label,stacks:Math.round(g.stacks*10)/10,boxes:g.boxes})),emptyBoxes:pc.emptyBoxes,
    rule:{threshold:c.THRESHOLD,box:c.BOX,keep:c.KEEP},trashStats:c.trashStats(),sellStats:require('../automation/sell').stats(),boxes,task:tasks.active(['storage_upkeep'])[0]||null});
  }catch(e){res.status(500).json({error:e.message});}
 });
 router.put('/storage-upkeep/trash',(req,res)=>{try{const t=compact().setTrashConfig(req.body||{});res.json({trash:t,message:'Trash settings saved'});}catch(e){res.status(400).json({error:e.message});}});
 router.put('/storage-upkeep/compact',(req,res)=>{try{const t=compact().setCompactConfig(req.body||{});res.json({compact:t,message:'Compacting settings saved'});}catch(e){res.status(400).json({error:e.message});}});
 // The group key, plain flag and label of an item variant (for picking trash rules).
 router.get('/storage-upkeep/item/:fingerprint',(req,res)=>{
  const SB=require('../storage/shulker-boxes'),{plainDesc}=require('../storage/item-identity');
  const row=db.prepare('SELECT item_json FROM chest_contents WHERE fingerprint=? LIMIT 1').get(req.params.fingerprint)||db.prepare('SELECT item_json FROM shulker_contents WHERE fingerprint=? LIMIT 1').get(req.params.fingerprint);
  if(!row)return res.status(404).json({error:'Item not found in the index'});
  const d=JSON.parse(row.item_json),g=SB.groupKey(d);
  res.json({fingerprint:d.fingerprint,name:d.name,displayName:d.displayName,plain:plainDesc(d),group:g,groupLabel:SB.groupLabel(g,d),stackSize:d.stackSize});
 });
 router.post('/storage-upkeep/run',(req,res)=>{
  try{
   if(conn.getState().status!=='online')throw Error('The storage bot must be online');
   if(hold())throw Error('Transfer recovery required first');
   const existing=tasks.active(['storage_upkeep'])[0];if(existing)throw Error(`Trash & compacting task #${existing.id} is already ${existing.status}`);
   const what=req.body?.what;const task=tasks.enqueue('storage_upkeep',{trash:what!=='compact',compact:what!=='trash',manual:true});
   res.json({task,message:`Queued trash & compacting task #${task.id}`});
  }catch(e){res.status(409).json({error:e.message});}
 });
 // Organize page: what the bot remembers about every Storage chest.
 router.get('/organize',(req,res)=>{
  try{
   const placement=require('../storage/placement');const raw=placement.defaultLoad();const data={...raw,layout:raw.layout||new Map()};const info=placement.describe(data);
   const {category}=require('../storage/categories');const homes=placement.homeMap(data);
   const homesBy=new Map();for(const [cat,id] of homes)(homesBy.get(id)||homesBy.set(id,[]).get(id)).push(cat);
   const chests=[...info.values()].map(d=>({id:d.chest.id,name:d.chest.detected_name||d.chest.name,x:d.chest.x,y:d.chest.y,z:d.chest.z,
    scanned:d.scanned,slots:d.slots,used:d.used,free:d.free,empty:d.empty,double:d.slots===54,category:[...d.owns].join(', ')||null,owns:[...d.owns],
    outOfPlace:[...d.types.keys()].filter(n=>!d.owns.has(category(n))).length,
    types:[...d.types].sort((a,b)=>b[1]-a[1]).map(([name,count])=>({name,count,category:category(name)})),homes:homesBy.get(d.chest.id)||[]}));
   const spread=new Map();for(const c of chests)for(const o of c.owns)spread.set(o,(spread.get(o)||0)+1);
   const plan=require('../automation/consolidate').planMoves(data);
   res.json({chests,summary:{chests:chests.length,empty:chests.filter(c=>c.empty).length,full:chests.filter(c=>c.scanned&&c.free===0).length,
    unscanned:chests.filter(c=>!c.scanned).length,doubles:chests.filter(c=>c.double).length,
    mixed:chests.filter(c=>c.outOfPlace).length,unsorted:plan.moves.length,labeled:plan.labeled,freeChests:plan.empty,
    categories:[...spread].sort((a,b)=>b[1]-a[1]).map(([name,chests])=>({name,chests})),
    movesPlanned:plan.moves.reduce((n,m)=>n+m.give.size,0)},
    options:require('../storage/categories').options(),containerTypes:registry.containerTypes(),containerLabels:registry.KINDS,
    containerCounts:(()=>{const n={};for(const c of registry.list())if(c.role==='storage'&&c.kind)n[c.kind]=(n[c.kind]||0)+1;return n;})(),speed:require('../config/speed').mode(),optionLabels:require('../storage/categories').OPTIONS,
    unreachable:(()=>{try{return JSON.parse(db.prepare("SELECT value FROM settings WHERE key='storage_unreachable'").get()?.value||'[]');}catch{return [];}})(),
    task:tasks.active(['consolidate_storage'])[0]||null});
  }catch(e){res.status(500).json({error:e.message});}
 });
 // Which container kinds Storage may use (chests, trapped chests, barrels, shulker boxes).
 router.put('/organize/containers',(req,res)=>{
  try{
   if(tasks.busy())throw Error('Wait for the current task to finish before changing container types');
   const t=registry.setContainerTypes(req.body||{});const off=Object.entries(t).filter(([,v])=>!v).map(([k])=>registry.KINDS[k]);
   const message=off.length?`Storage won't use: ${off.join(', ')}`:'Storage uses every container type';log('info',message);res.json({containerTypes:t,message});
  }catch(e){res.status(409).json({error:e.message});}
 });
 // Drop-Off handling: classic (pre-1.8.1) or modern (1.8.1-1.11.2).
 router.get('/organize/click-mode',(req,res)=>res.json({mode:require('../config/click-mode').mode()}));
 router.put('/organize/click-mode',(req,res)=>{
  try{const m=require('../config/click-mode').setMode(String(req.body?.mode||''));log('info',`Drop-Off handling: ${m}`);res.json({mode:m,message:m==='classic'?'Classic Drop-Off handling on. It applies from the next sort.':'New Drop-Off handling on. It applies from the next sort.'});}
  catch(e){res.status(400).json({error:e.message});}
 });
 // Unpack filled shulker boxes found in Drop-Off chests (off by default).
 router.get('/organize/unpack-shulkers',(req,res)=>res.json({enabled:require('../automation/shulker-unpack').enabled()}));
 router.put('/organize/unpack-shulkers',(req,res)=>{
  try{const on=require('../automation/shulker-unpack').setEnabled(req.body?.enabled===true);log('info',`Unpack shulker boxes from Drop-Off chests: ${on?'on':'off'}`);res.json({enabled:on,message:on?'Shulker unpacking on. It applies from the next Drop-Off sort.':'Shulker unpacking off. Shulker boxes are stored as they are.'});}
  catch(e){res.status(400).json({error:e.message});}
 });
 // Speed: normal (player-like) or fast.
 router.get('/organize/speed',(req,res)=>res.json({mode:require('../config/speed').mode()}));
 router.put('/organize/speed',(req,res)=>{
  try{const m=require('../config/speed').setMode(String(req.body?.mode||''));const bot=conn.getBot();if(bot)require('../config/speed').applyMovement(bot);log('info',`Storage bot speed: ${m}`);res.json({mode:m,message:m==='fast'?'Fast mode on. It applies from the next click.':'Normal, player-like speed'});}
  catch(e){res.status(400).json({error:e.message});}
 });
 // Sorting options (all off by default): finer groups for the labels.
 router.put('/organize/options',(req,res)=>{
  try{
   if(tasks.active(['consolidate_storage'])[0]||tasks.busy())throw Error('Wait for the current task to finish before changing sorting options');
   if(hold())throw Error('Transfer recovery required first');
   const cats=require('../storage/categories');const before=JSON.stringify(cats.options());const options=cats.setOptions(req.body||{});
   let message='Sorting options saved';
   if(JSON.stringify(options)!==before){const r=require('../storage/placement').relabelAll();message+=`. ${r.relabeled} chest label(s) updated${r.freed?`, ${r.freed} empty chest(s) freed`:''}. Press Sort storage chests to re-sort.`;log('info',message,{options});}
   res.json({options,message});
  }catch(e){res.status(409).json({error:e.message});}
 });
 // Optimise storage: relabel so groups use the chests nearest the Drop-Off chests, then Sort.
 router.post('/organize/optimise',(req,res)=>{
  try{
   if(conn.getState().status!=='online')throw Error('Bot must be online');
   if(hold())throw Error('Transfer recovery required first');
   if(tasks.active(['consolidate_storage'])[0]||tasks.busy())throw Error('Wait for the current task to finish first');
   const anchors=registry.list().filter(c=>c.enabled&&c.role==='dropoff');
   const placement=require('../storage/placement');const r=placement.optimiseLayout(anchors);
   if(!r.ok)throw Error(r.message);
   placement.saveLayout(r.layout);
   const task=tasks.enqueue('consolidate_storage',{});
   const message=`Optimise storage: ${r.groups} groups now use the ${r.used} chests nearest the Drop-Off chests (${r.free} further chests will be emptied). ${r.changed} chest(s) need their items moved; Sort #${task.id} queued.`;
   log('info',message);res.json({task,message});
  }catch(e){res.status(409).json({error:e.message});}
 });
 router.post('/organize/consolidate',(req,res)=>{
  try{
   if(conn.getState().status!=='online')throw Error('Bot must be online');
   if(hold())throw Error('Transfer recovery required first');
   const existing=tasks.active(['consolidate_storage'])[0];if(existing)throw Error(`Sort task #${existing.id} is already queued or running`);
   const task=tasks.enqueue('consolidate_storage',{});log('info',`Queued Sort storage chests #${task.id}`);res.json({task,message:`Queued Sort storage chests #${task.id}`});
  }catch(e){res.status(409).json({error:e.message});}
 });
 // Folds double-chest halves that were registered as two chests. Only chests in
 // loaded chunks (near the bot) can be checked; the rest fold as the bot opens them.
 router.post('/organize/fix-doubles',(req,res)=>{
  try{
   const bot=conn.getBot();if(conn.getState().status!=='online'||!bot?.entity)throw Error('Bot must be online');
   if(tasks.busy())throw Error('Wait for the active task to finish');if(hold())throw Error('Transfer recovery required first');
   const {foldDouble}=require('../bot/chest-access');const all=registry.list();let checked=0,merged=0;
   for(const c of all){if(!registry.list().some(x=>x.id===c.id))continue;if(!bot.blockAt?.(new (require('vec3').Vec3)(c.x,c.y,c.z)))continue;checked++;merged+=foldDouble(bot,c);}
   const message=`Checked ${checked} loaded chest(s); merged ${merged} duplicate half${merged===1?'':'s'}${checked<all.length?'. Chests far from the bot fold when it next opens them.':''}`;
   log('info',message);res.json({checked,merged,message});
  }catch(e){res.status(409).json({error:e.message});}
 });
 router.post('/dropoff/sort',(req,res)=>{try{require('../automation/sorting-engine').clearNoRoom();res.json({ok:true,...queueSort(req.body?.dropoffChestId)});}catch(e){res.status(409).json({error:e.message});}});
}

module.exports = { mount, status, commands, queueSort };
