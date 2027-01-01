// Food chest refill (1.25.0).
const {test}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE chests(id INTEGER PRIMARY KEY,x INT,y INT,z INT,role TEXT,name TEXT,detected_name TEXT,enabled INT,last_scanned_at TEXT);
CREATE TABLE chest_contents(chest_id INT,slot INT,fingerprint TEXT,item_name TEXT,display_name TEXT,item_json TEXT,count INT,observed_at TEXT);`);
db.transaction=fn=>(...a)=>fn(...a);
const plain=name=>JSON.stringify({name,components:[],lore:[],enchants:[]});
const put=(chest,slot,name,count,json=plain(name))=>db.prepare('INSERT INTO chest_contents VALUES(?,?,?,?,?,?,?,?)').run(chest,slot,'fp-'+name+(json===plain(name)?'':'-x'),name,name,json,count,'now');
db.prepare("INSERT INTO chests VALUES(1,0,64,0,'food','Food',null,1,'now')").run();
db.prepare("INSERT INTO chests VALUES(2,5,64,0,'storage','Food store',null,1,'now')").run();
db.prepare("INSERT INTO chests VALUES(3,9,64,0,'storage','Bread store',null,1,'now')").run();
const list=()=>db.prepare('SELECT * FROM chests').all();
stub('../src/host/database',db);stub('../src/host/logger',{log(){}});
stub('../src/storage/chest-registry',{list});
stub('../src/host/cancellation',{check(){},CancelledError:class extends Error{}});
stub('../src/automation/food',{getSettings:()=>({exclusions:['rotten_flesh','golden_apple'],raw:['potato']})});
stub('../src/storage/inventory-index',{locations:f=>db.prepare("SELECT cc.chest_id,cc.count FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id WHERE fingerprint=? AND c.role='storage'").all(f)});
const bot={entity:{position:{x:0,y:64,z:0}},registry:{foodsByName:{cooked_beef:{foodPoints:8},bread:{foodPoints:5},rotten_flesh:{foodPoints:4},golden_apple:{foodPoints:4}}}};
stub('../src/host/connection',{getBot:()=>bot});
const moves=[];
stub('../src/storage/transfer',{
 withWindow:async(b,c,fn)=>fn({}),snapshot(){},
 transfer:async(b,src,dest,f,limit)=>{const row=db.prepare('SELECT rowid,count,item_name FROM chest_contents WHERE chest_id=? AND fingerprint=?').get(src.id,f);if(!row)return 0;const n=Math.min(limit,row.count);
  db.prepare('UPDATE chest_contents SET count=count-? WHERE rowid=?').run(n,row.rowid);put(dest.id,50+moves.length,row.item_name,n);moves.push([src.id,dest.id,row.item_name,n]);return n;}
});
const fc=require('../src/automation/food-chest');

test('settings: defaults, fill never below the refill mark',()=>{
 assert.deepEqual(fc.config(),fc.DEFAULTS);
 assert.deepEqual(fc.validate({min:300,fill:100}),{enabled:true,min:300,fill:300,checkMinutes:5});
});
test('allowed food: Auto eat exclusions and golden apples are left out',()=>{
 assert.deepEqual(fc.foodNames(bot).sort(),['bread','cooked_beef']);
});
test('counts only allowed plain food; a low chest is found',()=>{
 put(1,0,'cooked_beef',20);put(1,1,'rotten_flesh',64);put(1,2,'bread',30,JSON.stringify({name:'bread',customName:'Magic bread'}));
 assert.equal(fc.countIn(1,fc.foodNames(bot)),20);
 assert.equal(fc.low(bot).length,1);
});
test('takes the food Storage has most of, and stops at the fill mark',async()=>{
 put(2,0,'cooked_beef',100);put(3,0,'bread',500);
 const queued=[];const tasks={active:()=>[],enqueue:(t,p)=>{queued.push(t);return {id:1};}};
 fc.check(bot,tasks);assert.deepEqual(queued,['stock_food_chest']);
 fc.check(bot,tasks);assert.equal(queued.length,1,'next check waits checkMinutes');
 const r=await fc.run({},{id:1},()=>{});
 assert.equal(r.moved,556);assert.deepEqual(moves[0],[3,1,'bread',500]);assert.deepEqual(moves[1],[2,1,'cooked_beef',56]);
 assert.equal(fc.countIn(1,fc.foodNames(bot)),576);
 assert.equal(fc.low(bot).length,0);
});
test('a full enough chest is left alone unless asked',async()=>{
 moves.length=0;const r=await fc.run({},{id:2},()=>{});assert.equal(r.moved,0);assert.equal(moves.length,0);
});
// 1.29.26, live 2027-01-01: a Food chest full of raw potatoes, which bots leave until nothing else is left, counted as stocked.
test('food that is ready to eat goes first; raw food counts only while Storage has nothing else',async()=>{
 bot.registry.foodsByName.potato={foodPoints:1};db.exec('DELETE FROM chest_contents');moves.length=0;
 put(1,0,'potato',300);put(2,0,'potato',900);assert.equal(fc.low(bot).length,0,'only potatoes anywhere: they count');
 put(3,0,'bread',100);assert.equal(fc.low(bot)[0].count,0);assert.deepEqual(fc.storageFood(bot).map(x=>x.name),['bread','potato']);
 fc.setConfig({min:50,fill:80});await fc.run({});assert.deepEqual(moves,[[3,1,'bread',80]]);assert.equal(fc.low(bot).length,0);
});
test('a refill between sorting trips: only one that waits, only with an empty bag, and a failure does not end the sort',async()=>{
 db.exec("CREATE TABLE tasks(id INTEGER PRIMARY KEY,type TEXT,status TEXT,payload TEXT,error TEXT,completed_at TEXT,pin INTEGER,bot_id INTEGER);DELETE FROM chest_contents");put(3,0,'bread',500);moves.length=0;
 let cargo=true;stub('../src/automation/self-sort',{hasCargo:()=>cargo});stub('../src/storage/holds',{get:()=>null});
 const tasks={active:()=>db.prepare("SELECT * FROM tasks WHERE status IN ('queued','running')").all()},status=()=>db.prepare('SELECT status FROM tasks ORDER BY id DESC').get().status;
 assert.equal(await fc.between(tasks),false);
 db.exec("INSERT INTO tasks(type,status,payload) VALUES('stock_food_chest','queued','{}')");assert.equal(await fc.between(tasks),false);assert.equal(status(),'queued');
 cargo=false;assert.equal(await fc.between(tasks),true);assert.equal(status(),'cancelled');assert.deepEqual(moves,[[3,1,'bread',80]]);assert.equal(await fc.between(tasks),false);
 db.exec("DELETE FROM chest_contents WHERE chest_id=1;INSERT INTO tasks(type,status,payload) VALUES('stock_food_chest','queued','{}')");const T=require('../src/storage/transfer'),was=T.transfer;T.transfer=async()=>{throw Error('no answer');};
 try{assert.equal(await fc.between(tasks),false);}finally{T.transfer=was;}
});
