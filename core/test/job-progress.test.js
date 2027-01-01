// What the job plugins say about how far a bot is (PLUGINS.md, "Getting something done"): every plugin really
// started, asked the way Progress and alerts asks, first without a bot in the game and then about real orders.
const {test}=require('node:test');const assert=require('node:assert/strict');const path=require('node:path'),fs=require('node:fs'),EventEmitter=require('node:events');
const dir=path.join(__dirname,'../../plugins'),there=n=>fs.existsSync(path.join(dir,n,'package.json'));
const host=require('../src/plugins/host');
test('jobs say how far they are, and count what they make',{skip:!there('alerts')||!there('crafting')},t=>{
 const Database=require('better-sqlite3'),db=new Database(':memory:'),before=globalThis.TorikBotShared;globalThis.TorikBotShared={};t.after(()=>{globalThis.TorikBotShared=before;});
 db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');const put=(k,v)=>db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(k,JSON.stringify(v));
 const on=[],bot=id=>({id,name:`B${id}`,username:`u${id}`,state:{status:'offline',enabled:true}}),lib=require('mineflayer-pathfinder');
 const c={pluginsDir:dir,settings:{pluginPaths:[],webPort:1},log(){},db,cancellation:{},navigation:{navigate(){},ready(){}},connection:{getBot:()=>null,getState:()=>({status:'offline'}),events:new EventEmitter(),goals:lib.goals,Movements:lib.Movements},
  bots:{list:()=>[bot(1),bot(2)],storageBotId:()=>9,onConnect:fn=>on.push(fn),notify(){},addStorageBotVeto(){},addRoleProvider(){},rolesChanged(){},events:new EventEmitter()},
  queue:{register(){},addGate(){},enqueue(){},active:()=>[],list:()=>[],busy:()=>false,blocker:()=>null,cancel(){},cancelAll(){},processQueue(){},events:new EventEmitter(),automationPaused:()=>false,pauseAutomation(){},resumeAutomation(){}},
  router:host.Router(),registry:host.createRegistry(),skip:d=>path.basename(d)==='storage'};
 for(const n of ['crafting','anvil','brewing','kits','smelting'])put(`${n}_config`,{botId:1});
 const records=host.loadPlugins(c);t.after(()=>host.shutdownPlugins(records,c.registry));for(const r of records)assert.equal(r.loaded,true,`${r.name}: ${r.error}`);
 const S=globalThis.TorikBotShared,limits=require(path.join(dir,'alerts/src/store')).LIMITS;
 for(const [k,j] of Object.entries(S.jobs))if(typeof j.progress==='function')assert.doesNotThrow(()=>j.progress(1),k);
 for(const k of Object.keys(limits))if(!['order','offline','asleep'].includes(k)){assert.equal(typeof S.jobs[k]?.progress,'function',k);assert.equal(S.jobs[k].progress(1),null,`${k}: nothing of it runs`);}
 const store=n=>require(path.join(dir,n,'src/store')).create(db),made=[];S.tally=(...a)=>{if(a[3]>0)made.push(a.join(' '));};
 const craft=store('crafting');const id=craft.add?.('torch',64)?.id??db.prepare("INSERT INTO crafting_orders(item,count) VALUES('torch',64)").run().lastInsertRowid;craft.update(id,{made:16,status:'running'});craft.update(id,{made:16,message:'again'});craft.update(id,{made:32});
 assert.deepEqual(S.jobs.crafting.progress(1).orders.map(o=>[o.what,o.made,o.count,o.status]),[['torch',32,64,'running']]);
 const anvil=store('anvil'),a=anvil.addOrder({name:'Fire Aspect',level:5,count:2});anvil.updateOrder(a.id,{made:1,status:'failed',failures:3,retryAt:5});
 assert.deepEqual(S.jobs.anvil.progress(1).orders.map(o=>[o.what,o.made,o.retries,o.fails]),[['fire_aspect_5',1,true,3]]);
 const list=[{id:1,potion:'healing',variant:'base',form:'splash',count:3,made:0,status:'queued'}];put('brewing_orders',list);const brew=store('brewing');brew.updateOrder(1,{made:3,status:'done'});brew.updateOrder(1,{made:0,status:'queued'});
 assert.equal(S.jobs.brewing.progress(1).orders[0].what,'healing_splash_potion');
 put('kits_orders',[{id:1,type:'kit',name:'My secret kit',count:2,made:0,status:'queued'}]);store('kits').updateOrder(1,{made:1});assert.equal(S.jobs.kits.progress(1).orders[0].what,'kit');
 assert.deepEqual(made,['1 made torch 16','1 made torch 16','1 made fire_aspect_5_book 1','1 made healing_splash_potion 3','1 made kit 1']);
 put('trading_last',{1:{ok:false,finished:5,message:'no way'}});assert.deepEqual(S.jobs.trading.progress(1).runs,{at:5,ok:false,why:'no way'});
 put('librarian_last',{1:{ok:false,stopped:true,finished:6,message:'Stopped'}});assert.equal(S.jobs.librarian.progress(1).runs.ok,null,'stopped by hand is no failure');
 put('smelting_status',{botId:1,lastRunAt:'x',lastError:'full'});assert.deepEqual(S.jobs.smelting.progress(1).runs,{at:'x',ok:false,why:'full'});
});
test('the states they go by are ones their runners really have',()=>{
 for(const n of ['fishing','farming','ranch','building'])if(there(n)){const line=fs.readFileSync(path.join(dir,n,'index.js'),'utf8').split('progress: id =>')[1].split('\n').slice(0,n==='building'?4:1).join('\n');
  const src=fs.readdirSync(path.join(dir,n,'src')).filter(f=>f.endsWith('.js')).map(f=>fs.readFileSync(path.join(dir,n,'src',f),'utf8')).join('\n');
  const states=[...line.matchAll(/status === "(\w+)"|\[("night", "stocked")\]/g)].flatMap(m=>m[1]?[m[1]]:['night','stocked']);assert.ok(states.length,n);
  for(const s of states)assert.ok(src.includes(`set("${s}"`)||src.includes(`status = "${s}"`),`${n}: nothing sets "${s}"`);
  for(const m of line.matchAll(/\/([^\/\n]+)\/\.test/g))for(const w of m[1].split('|'))assert.ok(src.includes(w),`${n}: nothing says "${w}"`);}
});
test('a finished job is named the way it is registered',()=>{
 const all=['building','gathering','librarian-reroll','tree-harvester'].filter(there);
 for(const n of all){const files=[path.join(dir,n,'index.js'),...fs.readdirSync(path.join(dir,n,'src')).map(f=>path.join(dir,n,'src',f))].filter(f=>f.endsWith('.js')),src=files.map(f=>fs.readFileSync(f,'utf8')).join('\n');
  const said=[...src.matchAll(/jobDone\?\.\([\w.]+, "([\w-]+)"\)/g)].map(m=>m[1]);assert.ok(said.length,n);for(const x of said)assert.ok(src.includes(`jobs["${x}"] =`)||src.includes(`jobs.${x} =`)||src.includes(`JOB = "${x}"`),`${n}: ${x}`);}
});
