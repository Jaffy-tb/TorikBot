const {test}=require('node:test');const assert=require('node:assert/strict');const path=require('node:path');const {DatabaseSync}=require('node:sqlite');
const host=require('../src/plugins/host');
const fixtures=path.join(__dirname,'fixtures');
function core(){const d=new DatabaseSync(':memory:');d.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');const registered=new Map();
 return {registered,pluginsDir:fixtures,settings:{pluginPaths:[],webPort:1},log(){},db:d,cancellation:{},navigation:{navigate(){},ready(){}},
 connection:{getBot:()=>null,getState:()=>({status:'offline'}),resetSession(){},events:{},goals:{}},
 queue:{register:(t,h,o)=>registered.set(t,{h,o}),addGate(){},enqueue(){},active:()=>[],list:()=>[],busy:()=>false,blocker:()=>null,cancel(){},cancelAll(){},processQueue(){},events:{},automationPaused:()=>false,pauseAutomation(){},resumeAutomation(){}},
 router:host.Router(),registry:host.createRegistry()};}
test('finds plugins in the plugins folder and hands them the documented context',()=>{
 const c=core();const records=host.loadPlugins(c);const hello=records.find(r=>r.name==='hello');
 assert.equal(hello.loaded,true);assert.equal(hello.enabled,true);assert.equal(hello.version,'0.1.0');assert.ok(c.registered.has('hello'));
 assert.ok(c.registry.commands.has('hello'),'command names are lower-cased');
 assert.deepEqual(c.registry.pages,['/hello']);assert.deepEqual(c.registry.pagesByPlugin,{hello:['/hello']});assert.equal(c.registry.ticks.length,1);assert.deepEqual(c.registry.status[0](),{hello:true});
 const ctx=hello.instance.ctx;
 for(const key of ['bot','navigation','cancellation','db','log','config','tasks','http','commands','status','ui','schedule'])assert.ok(key in ctx,`ctx.${key}`);
 assert.ok(Object.isFrozen(ctx.config));
});
test('a plugin built for another API version is reported, not fatal',()=>{
 const records=host.loadPlugins(core());const old=records.find(r=>r.name==='old');
 assert.equal(old.loaded,false);assert.match(old.error,/plugin API 0/);assert.ok(records.find(r=>r.name==='hello').loaded);
});
test('a plugin switched off is not loaded, and the choice is saved in settings',()=>{
 const c=core();host.setEnabled(c.db,'hello',false);
 const records=host.loadPlugins(c);const hello=records.find(r=>r.name==='hello');
 assert.equal(hello.enabled,false);assert.equal(hello.loaded,false);assert.equal(c.registered.size,0);
 host.setEnabled(c.db,'hello',true);assert.equal(host.disabledSet(c.db).has('hello'),false);
});
test('without the storage plugin no bot is the storage bot, so every bot can take a job',()=>{
 const c={...core(),storageOff:true,bots:{list:()=>[{id:1,name:'A',storageBot:true}],storageBotId:()=>1,storageBotIds:()=>[1],isStorageBot:()=>true}};
 const off=host.createContext('x',c).bots,on=host.createContext('x',{...c,storageOff:false}).bots;
 assert.equal(off.storageBotId(),null);assert.deepEqual(off.storageBotIds(),[]);assert.equal(off.isStorageBot(1),false);assert.equal(off.list()[0].storageBot,false);
 assert.equal(on.storageBotId(),1);assert.equal(on.isStorageBot(1),true);assert.equal(on.list()[0].storageBot,true);
});
test('a plugin counts as used while it is installed and switched on, wherever its folder is',t=>{
 const c=core();assert.equal(host.uses(c,'hello-plugin'),true);assert.equal(host.uses(c,'storage'),false);host.setEnabled(c.db,'hello-plugin',false);assert.equal(host.uses(c,'hello-plugin'),false);
 const dir=require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(),'elsewhere-'));t.after(()=>require('node:fs').rmSync(dir,{recursive:true}));
 require('node:fs').writeFileSync(path.join(dir,'package.json'),'{"name":"torikbot-storage"}');c.settings.pluginPaths=[dir];assert.equal(host.uses(c,'storage'),true);
});
