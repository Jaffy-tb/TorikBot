const {test}=require('node:test');const assert=require('node:assert/strict');
const Database=require('better-sqlite3');const {Vec3}=require('vec3');
const registry=require('prismarine-registry')('1.21.4');const Item=require('prismarine-item')(registry);
const {create,settingsOf}=require('../src/standalone/chests');
const containers=require('../src/shared/containers');
const goals={GoalNear:class{}};
const db=()=>{const d=new Database(':memory:');d.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');return d;};
const stack=(name,count,slot)=>Object.assign(new Item(registry.itemsByName[name].id,count),{slot});
const botAt=(x,y,z)=>({entity:{position:new Vec3(x,y,z)},registry,blockAt:()=>null,closeWindow(){},inventory:{items:()=>[]}});
function setup(opts={}){const d=db(),bot=botAt(0,64,0);const s=create({db:d,goals,bots:{list:()=>[{id:1}],get:()=>({getBot:()=>bot})},...opts});return {d,bot,s};}

test('jobs take only from "take" and "both" chests, and put only into "put" and "both"',t=>{
 const {s}=setup();t.after(s.stop);
 const take=s.add({x:10,y:64,z:0,use:'take'}),put=s.add({x:20,y:64,z:0,use:'put'}),both=s.add({x:30,y:64,z:0,use:'both'}),food=s.add({x:40,y:64,z:0,use:'food'});
 for(const id of [take,put,both,food])s.api.reportContents(id,[stack('bread',5,0)],{registry});
 assert.deepEqual(s.api.sources('bread').map(r=>r.chest.id).sort(),[take,both].sort());
 assert.equal(s.api.stock('bread'),10);assert.equal(s.api.totals('bread'),15,'food chests are not stock');
 assert.deepEqual(s.api.putChests().map(c=>c.id),[put,both]);
 assert.equal(s.api.accepts(botAt(0,64,0),{x:10,y:64,z:0}),false);assert.equal(s.api.accepts(botAt(0,64,0),{x:20,y:64,z:0}),true);
});
test('items go to the nearest chest with room',t=>{
 const {s,d,bot}=setup();t.after(s.stop);
 const near=s.add({x:5,y:64,z:0,use:'put'}),far=s.add({x:50,y:64,z:0,use:'put'});
 assert.equal(s.api.dropoffChest(bot).id,near);
 s.api.reportContents(near,[stack('stone',64,0)],{registry});d.prepare('UPDATE chests SET slot_count=1 WHERE id=?').run(near);
 assert.equal(s.api.dropoffChest(bot).id,far);
});
test('a chest a bot closes is up to date at once, whoever opened it',async t=>{
 const {s,bot}=setup();t.after(s.stop);
 const id=s.add({x:10,y:64,z:0});
 const {EventEmitter}=require('node:events'),w={title:'Large Chest',inventoryStart:27,slots:[stack('oak_log',12,0)]};
 const other=Object.assign(new EventEmitter(),bot,{openBlock:async()=>w});containers.install(other,2);
 await other.openBlock({name:'chest',position:new Vec3(10,64,0)});other.emit('windowClose',w);
 assert.equal(s.api.stock('oak_log'),12);assert.equal(s.list().find(c=>c.id===id).detected_name,null,'the standard title is not a name');
});
test('before planning, only chests not seen lately and within reach are opened; one that fails rests',async t=>{
 const opened=[];let clock=1e12;
 const {s,bot}=setup({now:()=>clock,open:async(b,p)=>{opened.push(p.x);if(p.x===20)throw Error('blocked');return {inventoryStart:27,slots:[stack('oak_log',7,0),...Array(26).fill(null)]};}});t.after(s.stop);
 for(const x of [10,20,1000])s.add({x,y:64,z:0});
 assert.equal(s.api.needsLook(bot),true);
 const r=await s.refresh(bot,{walk:async()=>{}});
 assert.deepEqual(opened,[10,20]);assert.equal(r.looked,1);assert.match(r.problems[0],/blocked/);assert.equal(s.api.stock('oak_log'),7);
 await s.refresh(bot,{walk:async()=>{}});assert.equal(opened.length,2,'nothing to look at again');
 clock+=11*60000;assert.equal(s.api.needsLook(bot),true);
});
test('removing a chest forgets what was in it, and what only storage can do says so',t=>{
 const {s}=setup();t.after(s.stop);const id=s.add({x:10,y:64,z:0});s.api.reportContents(id,[stack('stone',3,0)],{registry});
 s.remove(id);assert.equal(s.api.stock('stone'),0);assert.throws(()=>s.remove(id),/No such chest/);
 assert.throws(()=>s.api.deliver(),/needs the storage plugin/);assert.throws(()=>s.add({x:'',y:64,z:0}),/numbers/);
});
test('the home command must be a command, or empty',()=>{
 const c=settingsOf(db());assert.equal(c.get().homeCommand,'/home');assert.throws(()=>c.set({homeCommand:'home'}),/starts with/);
 assert.equal(c.set({homeCommand:''}).homeCommand,'');
});
