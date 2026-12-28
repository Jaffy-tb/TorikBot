const {test}=require('node:test');const assert=require('node:assert/strict');
const Database=require('better-sqlite3');const {Vec3}=require('vec3');
const standalone=require('../src/standalone');const trip=require('../src/standalone/home-trip');const {create:fighting,mayHit}=require('../src/standalone/fighting');
const db=()=>{const d=new Database(':memory:');d.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');return d;};
const bots={list:()=>[],get:()=>null};
test('with storage, Drop inventory and Combat on, core puts nothing in their place',()=>{
 const own={storage:{},homeDump:{},combat:{}},shared={...own};
 const s=standalone.start({db:db(),bots,goals:{},log(){},uses:()=>true,shared});
 assert.deepEqual(s.on,{chests:false,trip:false,fighting:false});for(const k of Object.keys(own))assert.equal(shared[k],own[k]);s.stop();
});
test('each stand-in appears only for the plugin that is missing',()=>{
 for(const [plugin,key] of [['storage','storage'],['inventory-drop','homeDump'],['combat','combat']]){
  const shared={};const s=standalone.start({db:db(),bots,goals:{},log(){},uses:n=>n!==plugin,shared});
  assert.deepEqual(Object.keys(shared),[key]);assert.equal(shared[key].basic,true);s.stop();
 }
});
const bot=at=>{const b={entity:{position:new Vec3(at,64,0)},blockAt:()=>null,registry:{foodsByName:{}},inventory:{items:()=>[{name:'stone',count:5,slot:9},{name:'iron_sword',count:1,slot:10}]}};return b;};
const make=(over={})=>{const used=[];const t=trip.create({db:null,goals:{},shared:()=>({storage:{putChests:()=>over.spots||[{x:5,y:64,z:0}]}}),config:()=>({homeCommand:over.cmd??'/home',homeWhenFull:true}),
 home:async b=>{over.home?.(b);return true;},chests:{fmt:p=>`${p.x}, ${p.y}, ${p.z}`,useChest:async(b,p)=>{used.push(p.x);b.inventory.items=()=>[{name:'iron_sword',count:1,slot:10}];}}});return {t,used};};
test('going home: near the chests it just puts things away, far away it uses the home command first',async()=>{
 let went=0;const near=make({home:()=>went++});
 assert.equal((await near.t.run(1,bot(0))).stored,5);assert.equal(went,0);assert.deepEqual(near.used,[5]);
 const far=make({home:b=>{went++;b.entity.position=new Vec3(0,64,0);}});
 assert.equal((await far.t.run(1,bot(5000))).stored,5);assert.equal(went,1);
});
test('going home says plainly what is missing',async()=>{
 await assert.rejects(make({spots:[]}).t.run(1,bot(0)),/Pick one on the Your chests page/);
 await assert.rejects(make({cmd:''}).t.run(1,bot(5000)),/no home command is set/);
 await assert.rejects(make().t.run(1,bot(5000)),/landed more than 128 blocks/);
});
const me={entity:{position:new Vec3(0,64,0),eyeHeight:1.62},inventory:{items:()=>[]},registry:{entitiesByName:{}},heldItem:null,on(){},lookAt:async()=>{},entities:{}};
const mob=(name,type,x,id=2)=>({id,name,type,position:new Vec3(x,64,0),height:1.8,width:.6});
test('it hits hostile mobs in reach while a job asks for it, and nothing else',()=>{
 const hit=[],b={...me,attack:e=>hit.push(e.name),entities:{1:mob('villager','passive',1,1),2:mob('cow','animal',1,2),3:mob('zombie','hostile',2,3),4:mob('zombie','hostile',5,4)}};
 const f=fighting({botOf:()=>b,now:()=>1e6});
 f.setOverride(1,'mobfarm',{killAura:true});f.step(1,f.stats(1)&&{owners:new Map([['mobfarm',{killAura:true}]]),struck:new Set(),at:0,hits:0,kills:0});
 assert.deepEqual(hit,['zombie']);
 f.clearOverride(1,'mobfarm');f.step(1,{owners:new Map(),struck:new Set(),at:0});assert.equal(hit.length,1);f.stop();
});
test('a job that names its mobs gets only those; villagers and players never',()=>{
 const rules={auraNeverNames:[],auraOnly:['silverfish','villager','player']};
 assert.equal(mayHit(me,mob('silverfish','hostile',1),rules),true);assert.equal(mayHit(me,mob('zombie','hostile',1),rules),false);
 assert.equal(mayHit(me,mob('villager','passive',1),rules),false);assert.equal(mayHit(me,mob('player','player',1),rules),false);
});
