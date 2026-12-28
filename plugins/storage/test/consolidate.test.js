require('./helpers/host');const {test}=require('node:test');const assert=require('node:assert/strict');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const bot={entity:{position:{x:0,y:64,z:0}}};
const chest=(id,extra={})=>({id,name:'c'+id,x:id,y:64,z:0,enabled:1,role:'storage',last_scanned_at:'t',slot_count:5,...extra});
const row=(chest_id,slot,item_name,count=64)=>({chest_id,slot,fingerprint:'fp-'+item_name,item_name,count,item_json:'{}'});
let data,calls,settings;
stub('../src/host/database',{prepare:sql=>({get:()=>sql.includes('storage_labels')&&settings.layout?{value:settings.layout}:undefined,run:v=>{if(sql.includes('storage_labels'))settings.layout=v;}})});
stub('../src/host/connection',{getBot:()=>bot});stub('../src/host/logger',{log(){}});
stub('../src/storage/chest-registry',{list:()=>data.chests});
const placement=require('../src/storage/placement');
// Fake bot trip: take the picked items out of the source, put each into the first chest
// the placement router would choose (respecting free slots), return the rest.
let failOnce=false;const blocked=new Set();stub('../src/automation/sort-recovery',{hold:()=>null,recoverAndUnload:async()=>({})});stub('../src/automation/self-sort',{hasCargo:()=>false});
stub('../src/automation/batch-sort',{runBatch:async(b,src,report,opts)=>{
 calls.push(src.id);if(blocked.has(src.id))throw Error(`Cannot access c${src.id} (#${src.id}, storage, x): No unobstructed standing position`);if(failOnce==='window'){failOnce=false;bot.currentWindow={selectedItem:null,async close(){bot.currentWindow=null;}};throw Error('Unconfirmed inventory click');}if(failOnce){failOnce=false;throw Error('Slot 81 changed before click; reconcile before retrying');}let moved=0,returned=0;
 const carried=data.rows.filter(r=>r.chest_id===src.id&&opts.pick({name:r.item_name}));
 for(const r of carried){
  const lay=()=>placement.loadLayout(require('../src/host/database'));
  let info=placement.describe({chests:data.chests,rows:data.rows,layout:lay()});
  let dest=[...info.values()].find(d=>d.chest.id!==src.id&&opts.consolidateFrom.accepts({name:r.item_name},d)&&d.used<5);
  if(!dest){const emp=[...info.values()].find(d=>d.chest.id!==src.id&&d.empty&&!d.owns.size);if(emp){placement.labelChest(emp.chest.id,r.item_name);dest=emp;}}
  if(dest){r.chest_id=dest.chest.id;r.slot=100+moved;moved+=r.count;}else returned+=r.count;
 }
 return {moved,returned};}});
const {consolidateStorage,planMoves}=require('../src/automation/consolidate');
const load=()=>({chests:data.chests,rows:data.rows.slice(),homes:new Map(),layout:placement.loadLayout(require('../src/host/database'))});
const where=()=>{const m={};for(const r of data.rows)(m[r.chest_id]||(m[r.chest_id]=new Set())).add(require('../src/storage/categories').category(r.item_name));return Object.fromEntries(Object.entries(m).map(([k,v])=>[k,[...v].sort()]));};

test('empties unsorted chests one at a time into labeled chests, using empty chests for new groups',async()=>{
 settings={};calls=[];
 data={chests:[chest(1),chest(2),chest(3),chest(4)],rows:[
  row(1,0,'stone'),row(1,1,'oak_log'),row(1,2,'bread'),
  row(2,0,'cobblestone'),row(2,1,'oak_planks'),row(2,2,'cooked_beef')]};   // 3 and 4 empty
 const r=await consolidateStorage({},null,()=>{},load,async()=>{});
 const labels=placement.loadLayout(require('../src/host/database'));
 assert.equal(r.left,0);
 for(const [id,cats] of Object.entries(where()))assert.equal(cats.length,1,`chest ${id} mixed: ${cats}`);
 for(const row of data.rows)assert.ok(labels.get(row.chest_id)?.has(require('../src/storage/categories').category(row.item_name)),'item in a chest without its label');
});
test('with no empty chest, a chest that is mostly one group is labeled where it stands',async()=>{
 settings={};calls=[];
 data={chests:[chest(1),chest(2),chest(3)],rows:[
  row(1,0,'stone'),row(1,1,'stone'),row(1,2,'oak_log'),row(1,3,'bread'),
  row(2,0,'oak_log'),row(2,1,'oak_planks'),row(2,2,'cobblestone'),row(2,3,'bread'),
  row(3,0,'bread'),row(3,1,'cooked_beef'),row(3,2,'granite')]};
 const r=await consolidateStorage({},null,()=>{},load,async()=>{});
 assert.deepEqual(where(),{1:['Stone & building'],2:['Wood'],3:['Food']});
 assert.equal(r.left,0);
});
test('chests the bot has not looked inside are scanned first',async()=>{
 settings={};calls=[];const scanned=[];
 data={chests:[chest(1),chest(2,{last_scanned_at:null,slot_count:null})],rows:[row(1,0,'stone')]};
 await consolidateStorage({},null,()=>{},load,async c=>{scanned.push(c.id);c.last_scanned_at='t';c.slot_count=5;});
 assert.deepEqual(scanned,[2]);
});
test('out of room: it stops, and leftover chests are labeled for the groups they hold',async()=>{
 settings={};calls=[];
 data={chests:[chest(1),chest(2)],rows:[...Array.from({length:4},(_,i)=>row(1,i,'stone')),row(1,4,'bread'),...Array.from({length:4},(_,i)=>row(2,i,'bread')),row(2,4,'oak_log')]};
 const r=await consolidateStorage({},null,()=>{},load,async()=>{});
 assert.ok(calls.length<15,`too many trips: ${calls.length}`);assert.equal(r.left,0);assert.ok(r.shared>=1);
});
test('a failed trip is checked and sorting carries on',async()=>{
 settings={};calls=[];failOnce=true;
 data={chests:[chest(1),chest(2),chest(3)],rows:[row(1,0,'stone'),row(1,1,'oak_log'),row(1,2,'bread')]};
 const r=await consolidateStorage({},null,()=>{},load,async()=>{});
 assert.equal(r.left,0);assert.ok(calls.length>=2);
});
test('a failed trip that leaves a chest open is closed and sorting carries on',async()=>{
 settings={};calls=[];failOnce='window';
 data={chests:[chest(1),chest(2),chest(3)],rows:[row(1,0,'stone'),row(1,1,'oak_log'),row(1,2,'bread')]};
 const r=await consolidateStorage({},null,()=>{},load,async()=>{});
 assert.equal(bot.currentWindow,null);assert.equal(r.left,0);
});
test('a chest the bot cannot reach is left out, reported, and the rest still gets sorted',async()=>{
 settings={};calls=[];blocked.add(2);
 data={chests:[chest(1),chest(2),chest(3),chest(4)],rows:[row(1,0,'stone'),row(1,1,'oak_log'),row(2,0,'bread'),row(2,1,'dirt')]};
 const r=await consolidateStorage({},null,()=>{},load,async()=>{});
 blocked.clear();
 assert.deepEqual(r.unreachable,[2]);assert.match(r.message,/couldn't reach 1 chest/);
 assert.equal(data.rows.filter(x=>x.chest_id===2).length,2);   // untouched
 const labels=placement.loadLayout(require('../src/host/database'));
 for(const x of data.rows.filter(x=>x.chest_id!==2))assert.ok(labels.get(x.chest_id)?.has(require('../src/storage/categories').category(x.item_name)));
});
test('sorting options: turning on finer groups relabels chests and the next sort splits them; turning off merges back',async()=>{
 const cats=require('../src/storage/categories');
 try{
  cats.useOptions({});settings={};calls=[];
  data={chests:[chest(1),chest(2),chest(3),chest(4),chest(5),chest(6)],rows:[
   row(1,0,'diamond_sword'),row(1,1,'iron_pickaxe'),row(1,2,'bow'),row(1,3,'diamond_pickaxe'),row(1,4,'iron_shovel'),
   row(2,0,'diamond_helmet'),row(2,1,'iron_boots'),row(2,2,'diamond_boots')]};
  await consolidateStorage({},null,()=>{},load,async()=>{});
  assert.deepEqual(Object.values(where()).map(g=>g.join()).sort(),['Armor','Tools & weapons']);
  cats.useOptions({splitArmor:true,meleeRanged:true,toolTypes:true});
  const r=placement.relabelAll(load());assert.equal(r.relabeled,2);
  const res=await consolidateStorage({},null,()=>{},load,async()=>{});assert.equal(res.left,0);
  for(const [id,g] of Object.entries(where()))assert.equal(g.length,1,`chest ${id} mixed: ${g}`);
  const groups=new Set(Object.values(where()).flat());
  for(const g of ['Pickaxes','Shovels','Melee weapons','Ranged weapons','Helmets','Boots'])assert.ok(groups.has(g),g);
  cats.useOptions({});placement.relabelAll(load());
  await consolidateStorage({},null,()=>{},load,async()=>{});
  const back=Object.values(where()).flat();assert.equal(back.filter(g=>g==='Tools & weapons').length,1,'tools merge back into one chest');
 }finally{cats.useOptions(null);}
});
