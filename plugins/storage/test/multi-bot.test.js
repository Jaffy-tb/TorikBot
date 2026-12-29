// Storage 1.24.0: several storage bots share the work (core rc.65 lanes).
const {fakeCtx}=require('./helpers/host');
const {test}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);`);
stub('../src/host/database',db);stub('../src/host/logger',{log(){}});
// Bot 1 is the storage bot, bot 2 a helper. runAs switches who "the calling code" works for.
let current=null;
fakeCtx.bots={storageBotId:()=>1,list:()=>[{id:1,name:'Main'},{id:2,name:'Helper'}],isStorageBot:id=>[1,2].includes(id)};
fakeCtx.bot={...fakeCtx.bot,id:()=>current??1,runAs:(id,fn)=>{const before=current;current=id;try{return fn();}finally{current=before;}}};
const holds=require('../src/storage/holds');
const leases=require('../src/storage/leases');
const placement=require('../src/storage/placement');
const {category}=require('../src/storage/categories');

test('each storage bot keeps its own transfer journal; the storage bot keeps the old key',()=>{
  holds.set({kind:'sort_batch',who:'main'});
  fakeCtx.bot.runAs(2,()=>{assert.equal(holds.get(),undefined,'the helper has no journal yet');holds.set({kind:'deliver',who:'helper'});assert.equal(holds.json().who,'helper');});
  assert.equal(holds.json().who,'main');
  const keys=db.prepare("SELECT key FROM settings ORDER BY key").all().map(r=>r.key);
  assert.deepEqual(keys,['transfer_hold','transfer_hold:2']);
  assert.deepEqual(holds.all().map(h=>[h.botId,holds.ownerId(h)]).sort((a,b)=>holds.ownerId({botId:a[0]})-holds.ownerId({botId:b[0]})),[[null,1],[2,2]]);
  assert.equal(holds.key('storage_shulker_pending',2),'storage_shulker_pending:2');
  fakeCtx.bot.runAs(2,()=>holds.clear());holds.clear();assert.equal(holds.any(),false);
});

const mkBot=name=>({username:name,entity:{},currentWindow:null,game:{dimension:'overworld'}});
test('one bot in a chest at a time; the lease ends with the window',async()=>{
  leases.reset();const a=mkBot('A'),b=mkBot('B'),k='overworld:1,64,1';
  assert.equal(leases.tryAcquire(a,k),true);
  const w={id:5};a.currentWindow=w;leases.bind(a,k,w);
  assert.equal(leases.tryAcquire(b,k),false);
  assert.equal(leases.heldByOther(b,k),'A');
  assert.equal(leases.wanted(a,k),true,'the holder hears that another bot is waiting');
  let got=false;const waiting=leases.acquire(b,k,{maxMs:5000}).then(()=>{got=true;});
  await new Promise(r=>setTimeout(r,120));assert.equal(got,false);
  a.currentWindow=null;   // A closed the chest
  await waiting;assert.equal(got,true);assert.equal(leases.heldByOther(a,k),'B');
  b.entity=null;          // B left the world: its lease lapses
  assert.equal(leases.tryAcquire(a,k),true);
});

test('an empty chest another bot is filling is only planned for that bot\'s item group',()=>{
  const chest=(id,x)=>({id,x,y:64,z:0,role:'storage',enabled:1,slot_count:27,last_scanned_at:'now'});
  const data={chests:[chest(1,1),chest(2,30)],rows:[],homes:new Map(),layout:new Map()};
  const claimed=new Map([[1,category('oak_log')]]);
  const stone=placement.plan([{fingerprint:'s',name:'stone',count:64}],data,{position:{x:0,y:64,z:0},claimed}).get('s');
  assert.equal(stone[0].id,2,'stone skips the nearer chest claimed for wood');
  const wood=placement.plan([{fingerprint:'w',name:'oak_log',count:64}],data,{position:{x:0,y:64,z:0},claimed}).get('w');
  assert.equal(wood[0].id,1,'wood may share the chest the other bot claimed for wood');
  // The router claims the empty chest it picks.
  const picks=[];const route=placement.router({load:()=>data,claimed:()=>new Map(),claim:(id,g)=>picks.push([id,g])});
  const step=route.next([{fingerprint:'s',name:'stone',count:64}],{x:0,y:64,z:0});
  assert.equal(step.chest.id,1);assert.deepEqual(picks,[[1,category('stone')]]);
});

test('trash rules and item groups are worked by one bot at a time',()=>{
  leases.reset();const a=mkBot('A'),b=mkBot('B');
  assert.equal(leases.takeUnit(a,'pack:cobblestone'),true);
  assert.equal(leases.takeUnit(b,'pack:cobblestone'),false);
  assert.equal(leases.unitTaken(b,'pack:cobblestone'),true);
  assert.equal(leases.takeUnit(b,'pack:dirt'),true);
  leases.dropUnit(a,'pack:cobblestone');assert.equal(leases.takeUnit(b,'pack:cobblestone'),true);
  leases.releaseAll(b);assert.equal(leases.unitTaken(a,'pack:dirt'),false);
});

test('a storage bot does not stop for the Drop-Off while another storage bot is free or sorting',()=>{
  let laneList=[{botId:1,primary:true,online:true,busy:true,taskId:10},{botId:2,primary:false,online:true,busy:false,taskId:null}];
  const active=[{id:11,type:'sort_dropoffs',status:'queued',pin:null}];
  stub('../src/host/connection',{id:()=>current??1,runAs:fakeCtx.bot.runAs,getBot:()=>null,getState:()=>({status:'online'})});
  stub('../src/host/tasks',{...fakeCtx.tasks,lanes:()=>laneList,busy:id=>laneList.find(l=>l.botId===(id??1))?.busy,active:types=>active.filter(t=>types==null||[].concat(types).includes(t.type))});
  delete require.cache[require.resolve('../src/plugin/tasks')];
  const tasks=require('../src/plugin/tasks');
  assert.equal(tasks.sortFirst(),null,'the free helper takes the queued sort');
  laneList[1]={...laneList[1],busy:true,taskId:12};
  assert.equal(tasks.sortFirst(),'a sort is waiting','nobody else is free');
  // forLane: what each lane would run.
  const rows=[{id:1,type:'sort_dropoffs',status:'queued',pin:null},{id:2,type:'drop_inventory',status:'queued',pin:null},{id:3,type:'sort_inventory',status:'queued',pin:2}];
  assert.deepEqual(tasks.forLane(rows,{botId:2,primary:false}).map(t=>t.id),[1,3]);
  assert.deepEqual(tasks.forLane(rows,{botId:1,primary:true}).map(t=>t.id),[1,2]);
});

test('a storage bot far from the storage chests goes home first; an unloaded chest is "too far", not missing (1.24.3)',async()=>{
  const {Vec3}=require('vec3');
  stub('../src/storage/chest-registry',{list:()=>[{id:1,x:100,y:64,z:100,role:'storage',enabled:1}]});
  delete require.cache[require.resolve('../src/bot/go-home')];
  const home=require('../src/bot/go-home');
  let pos=new Vec3(5000000,64,0);const loaded=()=>pos.x<1000;
  const bot={entity:{get position(){return pos;}},blockAt:p=>loaded()?{name:'chest',position:p}:null};
  assert.equal(home.nearBase(bot),false);
  let homeCmd=null;
  fakeCtx.lib={...fakeCtx.lib,teleport:{homeStill:async(b,o)=>{homeCmd=o.homeCommand;pos=new Vec3(98,64,98);return true;}}};
  assert.equal(await home.ensureHome(bot),true);assert.equal(homeCmd,'/home');assert.equal(home.nearBase(bot),true);
  assert.equal(await home.ensureHome(bot),false,'already home: nothing to do');
  pos=new Vec3(5000000,64,0);fakeCtx.lib={...fakeCtx.lib,teleport:{homeStill:async()=>false}};
  await assert.rejects(home.ensureHome(bot),/couldn't get home/);
});

test('a sort pinned to a storage bot that went offline is dropped, so Drop-Off sorting carries on (1.24.4)',()=>{
  const old=new Date(Date.now()-5*60000).toISOString().replace('T',' ').slice(0,19);
  const active=[{id:21,type:'sort_dropoffs',status:'queued',pin:2,created_at:old,payload:'{}'},{id:22,type:'recover_sort',status:'queued',pin:2,created_at:old,payload:'{}'}];
  const laneList=[{botId:1,primary:true,online:true,busy:true,taskId:9},{botId:2,primary:false,online:false,busy:false,taskId:null}];
  db.exec("CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY,type TEXT,status TEXT,error TEXT,completed_at TEXT)");
  for(const t of active)db.prepare("INSERT OR REPLACE INTO tasks(id,type,status) VALUES(?,?,?)").run(t.id,t.type,t.status);
  stub('../src/host/connection',{id:()=>current??1,runAs:fakeCtx.bot.runAs,getBot:()=>null,getState:()=>({status:'online'})});
  stub('../src/host/tasks',{...fakeCtx.tasks,automationPaused:()=>false,lanes:()=>laneList,busy:id=>laneList.find(l=>l.botId===(id??1))?.busy,blocker:()=>null,active:types=>active.filter(t=>types==null||[].concat(types).includes(t.type))});
  stub('../src/storage/chest-registry',{list:()=>[]});
  delete require.cache[require.resolve('../src/plugin/tasks')];
  require('../src/plugin/tasks').tick();
  const st=id=>db.prepare('SELECT status FROM tasks WHERE id=?').get(id).status;
  assert.equal(st(21),'cancelled');assert.equal(st(22),'queued','its own recovery stays');
});
