const {corePath}=require('./helpers/host');const path=require('node:path');
const {test}=require('node:test');const assert=require('node:assert/strict');const Module=require('module');
const placement=require('../src/storage/placement');
const chest=(id,extra={})=>({id,name:'c'+id,x:id*2,y:64,z:0,enabled:1,role:'storage',last_scanned_at:'t',slot_count:54,...extra});
const row=(chest_id,slot,item_name,count)=>({chest_id,slot,fingerprint:'fp-'+item_name,item_name,count,item_json:JSON.stringify({name:item_name,count,stackSize:64})});
const e=(name,count)=>({fingerprint:'fp-'+name,name,count});

test('items go to a chest of their category (home first), not a chest of another category',()=>{
 const data={chests:[chest(1),chest(2),chest(3),chest(4)],rows:[row(1,0,'cobblestone',64),row(2,0,'stone_bricks',10),row(3,0,'oak_log',64)],homes:new Map([['cat:Stone & building',2]])};
 const p=placement.plan([e('andesite',64)],data);assert.deepEqual(p.get('fp-andesite').map(c=>c.id).slice(0,3),[2,1,4]);
});
test('the chest holding most of the exact item comes first within its category',()=>{
 const data={chests:[chest(1),chest(2)],rows:[row(1,0,'cobblestone',64),row(1,1,'cobblestone',64),row(2,0,'cobblestone',3),row(2,1,'granite',64),row(2,2,'granite',64),row(2,3,'granite',64)],homes:new Map()};
 assert.equal(placement.plan([e('granite',5)],data).get('fp-granite')[0].id,2);
 assert.equal(placement.plan([e('cobblestone',5)],data).get('fp-cobblestone')[0].id,1);
});
test('new category claims an empty double chest; a chest mostly of another category is a later choice',()=>{
 const data={chests:[chest(1),chest(2,{slot_count:27}),chest(3)],rows:[row(1,0,'dirt',64),row(1,1,'dirt',64),row(1,2,'bread',5)],homes:new Map()};
 const p=placement.plan([e('cooked_beef',64)],data,{position:{x:2,y:64,z:0}});
 assert.deepEqual(p.get('fp-cooked_beef').map(c=>c.id),[3,2,1]);
});
test('two new categories do not share one empty chest, and an empty chest reserved for another category is a last resort',()=>{
 const data={chests:[chest(1),chest(2),chest(3)],rows:[],homes:new Map([['cat:Food',3]])};
 const p=placement.plan([e('stone',128),e('oak_log',64)],data);
 assert.equal(p.get('fp-stone')[0].id,1);assert.equal(p.get('fp-oak_log')[0].id,2);
 assert.equal(p.get('fp-oak_log').at(-1).id,3);
 // Same category shares: granite joins stone's claimed chest.
 const q=placement.plan([e('stone',128),e('granite',64)],data);assert.equal(q.get('fp-granite')[0].id,q.get('fp-stone')[0].id);
});
test('full chests are skipped for a new item, but a partial stack of the same item still fits',()=>{
 const full=Array.from({length:54},(_,s)=>row(1,s,s?'dirt':'stone',s?64:20));
 const data={chests:[chest(1),chest(2)],rows:full,homes:new Map()};
 assert.deepEqual(placement.plan([e('stone',10)],data).get('fp-stone').map(c=>c.id),[2,1]);
 assert.deepEqual(placement.plan([e('sand',10)],data).get('fp-sand').map(c=>c.id),[2]);
});
test('router visits one chest per step with every item that belongs there, and does not retry what did not fit',()=>{
 let data={chests:[chest(1),chest(2),chest(3)],rows:[row(1,0,'stone',1),row(1,1,'granite',1)],homes:new Map()};
 const r=placement.router({load:()=>data});const cargo=[e('stone',64),e('granite',64),e('oak_log',5)];
 const s1=r.next(cargo,{x:0,y:64,z:0});assert.equal(s1.chest.id,1);assert.deepEqual(s1.fingerprints.sort(),['fp-granite','fp-stone']);
 cargo[0].count=0;r.done(s1,cargo);   // granite did not fit in 1
 const s2=r.next(cargo,{x:0,y:64,z:0});assert.notEqual(s2.chest.id,1);
 r.unreachable(s2.chest.id,cargo);const s3=r.next(cargo,{x:0,y:64,z:0});assert.notEqual(s3.chest.id,s2.chest.id);
});
test('router excludes the source chest and falls back to unscanned chests when the index is unavailable',()=>{
 const r=placement.router({exclude:[1],load:()=>({chests:[chest(1,{last_scanned_at:null}),chest(2,{last_scanned_at:null})],rows:[],homes:new Map()})});
 assert.equal(r.next([e('stone',3)],{x:0,y:64,z:0}).chest.id,2);
});
test('chest category is the one filling most slots',()=>{
 const info=placement.describe({chests:[chest(1)],rows:[row(1,0,'bread',1),row(1,1,'stone',64),row(1,2,'granite',64)]});
 assert.equal(info.get(1).owner,'Stone & building');
});
test('layout keeps each chest for its main category and gives other categories their own chests',()=>{
 const data={chests:[chest(1),chest(2),chest(3),chest(4)],rows:[
  row(1,0,'stone',64),row(1,1,'stone',64),row(1,2,'bread',10),
  row(2,0,'granite',5),
  row(3,0,'oak_log',64),row(3,1,'oak_planks',64)],homes:new Map()};
 const layout=placement.computeLayout(data);
 assert.deepEqual([...layout.get(1).keys()],['Stone & building']);assert.deepEqual([...layout.get(3).keys()],['Wood']);
 const foodChest=[...layout].find(([,s])=>s.has('Food'))[0];assert.ok([2,4].includes(foodChest));
 const {planMoves}=require('../src/automation/consolidate');const {moves}=planMoves({...data,layout});
 assert.deepEqual(moves.map(m=>[m.chest.id,[...m.give]]).find(m=>m[0]===1),[1,['bread']]);
});
test('a saved layout is followed by drop-off sorting',()=>{
 const data={chests:[chest(1),chest(2)],rows:[row(1,0,'bread',1)],homes:new Map(),layout:new Map([[1,new Map([['Food',null]])],[2,new Map([['Wood',null]])]])};
 assert.equal(placement.plan([e('oak_log',5)],data).get('fp-oak_log')[0].id,2);
 assert.equal(placement.plan([e('cooked_beef',5)],data).get('fp-cooked_beef')[0].id,1);
});
test('shared chests keep each category to its planned slots',()=>{
 const data={chests:[chest(1,{slot_count:5}),chest(2)],rows:[row(1,0,'stone',64),row(1,1,'stone',64),row(1,2,'bread',64),row(2,0,'apple',64)],homes:new Map(),
  layout:new Map([[1,new Map([['Stone & building',4],['Food',1]])],[2,new Map([['Food',null]])]])};
 assert.equal(placement.plan([e('cooked_beef',5)],data).get('fp-cooked_beef')[0].id,2);   // food's one slot in chest 1 is used
 assert.equal(placement.plan([e('cobblestone',5)],data).get('fp-cobblestone')[0].id,1);
 assert.equal(placement.describe(data).get(1).misplaced,0);
});

test('similar names keeps food together (cooked salmon and cod) but still splits building blocks',()=>{
 const c=require('../src/storage/categories');c.useOptions({similarNames:true});
 try{assert.equal(c.category('cooked_salmon'),'Food');assert.equal(c.category('cooked_cod'),'Food');assert.equal(c.category('white_wool'),c.category('red_wool'));assert.notEqual(c.category('white_wool'),c.category('oak_stairs'));}
 finally{c.useOptions(null);}
});
test('optimise gives groups the chests nearest the Drop-Off chests, biggest group first',()=>{
 const p=require('../src/storage/placement');
 const chests=[1,2,3,4,5].map(i=>({id:i,x:i*10,y:0,z:0,slot_count:27,last_scanned_at:'x',enabled:1,role:'storage'}));
 const rows=[];for(let s=0;s<20;s++)rows.push({chest_id:5,slot:s,fingerprint:'stone',item_name:'stone',count:64,item_json:'{}'});
 for(let s=0;s<5;s++)rows.push({chest_id:4,slot:s,fingerprint:'bread',item_name:'bread',count:64,item_json:'{}'});
 const r=p.optimiseLayout([{x:0,y:0,z:0}],{chests,rows,homes:new Map(),layout:null});
 assert.ok(r.ok);assert.deepEqual([...r.layout.get(1).keys()],['Stone & building']);assert.deepEqual([...r.layout.get(2).keys()],['Food']);assert.equal(r.layout.has(4),false);assert.equal(r.layout.has(5),false);assert.equal(r.changed,2);
 assert.equal(p.optimiseLayout([],{chests,rows}).ok,false);
});
