const {corePath}=require('./helpers/host');const path=require('node:path');
// Core creates its tables; the plugin then runs its own schema on the same connection.
function openDb(){const db=require(path.join(corePath,'src/database/database'));const id=require.resolve('../src/host/database');require.cache[id]={id,filename:id,loaded:true,exports:db};require('../src/database/schema').migrate(db);return db;}
const test=require('node:test');const assert=require('node:assert/strict');const Module=require('module');
// Test real SQLite SQL with Node's built-in engine; no native addon install required here.
test('RC7 migration preserves chest metadata and snapshots, excludes old fingerprints, persists progress',()=>{
 const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(':memory:');
 d.exec(`CREATE TABLE chests(id INTEGER PRIMARY KEY,name TEXT,x INTEGER,y INTEGER,z INTEGER,role TEXT,enabled INTEGER,last_scanned_at TEXT,created_at TEXT, detected_name TEXT,role_manual INTEGER,UNIQUE(x,y,z));
 CREATE TABLE chest_contents(chest_id INTEGER,slot INTEGER,fingerprint TEXT,item_name TEXT,display_name TEXT,item_json TEXT,count INTEGER,observed_at TEXT,PRIMARY KEY(chest_id,slot));
 CREATE TABLE tasks(id INTEGER PRIMARY KEY,type TEXT,status TEXT,payload TEXT,result TEXT,error TEXT,created_at TEXT,started_at TEXT,completed_at TEXT);
 INSERT INTO chests VALUES(1,'Manual',1,64,2,'storage',1,'2026-01-01','2026-01-01','Named',1);
 INSERT INTO chest_contents VALUES(1,0,'old','diamond','Diamond','{}',4,'2026-01-01');
 INSERT INTO tasks(id,type,status,payload) VALUES(1,'deliver','queued','{}');`);
 const shim={prepare:s=>d.prepare(s),exec:s=>d.exec(s),pragma:()=>{},transaction:fn=>(...a)=>{d.exec('BEGIN');try{const r=fn(...a);d.exec('COMMIT');return r}catch(e){d.exec('ROLLBACK');throw e}}};
 const original=Module._load;Module._load=function(request,parent,...rest){if(request==='better-sqlite3')return function(){return shim};if(request==='../config/settings')return {dbPath:'/tmp/storage-rc7-test/db',storageMinY:-64};if(request==='../host/connection')return {getBot:()=>null};return original.call(this,request,parent,...rest)};
 try{
 const db=openDb();const index=require('../src/storage/inventory-index');
 assert.equal(db.prepare('SELECT detected_name FROM chests').get().detected_name,'Named');assert.equal(db.prepare('SELECT count FROM chest_contents').get().count,4);assert.equal(index.search().total,0);assert.equal(db.prepare('SELECT status FROM tasks').get().status,'failed');
 index.replaceChestContents(1,[{slot:0,name:'enchanted_book',displayName:'Enchanted Book',count:1,components:[{type:'stored_enchantments',data:{enchantments:[{id:'mending',level:1}]}}]}]);db.prepare("UPDATE chests SET last_scanned_at='2026-11-30' WHERE id=1").run();
 const r=index.search('mending',1,10);assert.equal(r.total,1);assert.equal(r.items[0].total,1);assert.deepEqual(r.items[0].enchants,[{name:'mending',level:1}]);assert.equal(index.locations(r.items[0].fingerprint).length,1);
 db.prepare("UPDATE tasks SET progress=? WHERE id=1").run(JSON.stringify({done:3,total:5}));assert.equal(JSON.parse(db.prepare('SELECT progress FROM tasks').get().progress).done,3);
 db.prepare("INSERT INTO chests(id,name,x,y,z,role,enabled,last_scanned_at) VALUES(2,'Dump',2,64,2,'dropoff',1,'2026-11-30')").run();
 const book={slot:0,name:'enchanted_book',displayName:'Enchanted Book',count:3,components:[{type:'stored_enchantments',data:{enchantments:[{id:'mending',level:1}]}}]};
 index.replaceChestContents(2,[book]);const all=index.search('mending').items[0];assert.equal(all.total,4);assert.equal(all.pending,3);assert.equal(all.stored,1);assert.equal(index.locations(all.fingerprint).length,1);
 const cargo=require('../src/storage/item-identity').describeItem({...book,count:2});index.replaceChestContents(2,[{...book,count:1}]);
 db.prepare("INSERT INTO settings(key,value) VALUES('transfer_hold',?)").run(JSON.stringify({kind:'sort_batch',phase:'verified',cargo:[cargo]}));const inFlight=index.search('mending').items[0];assert.equal(inFlight.total,4);assert.equal(inFlight.in_transit,2);assert.equal(index.totals().total_items,4);
 db.prepare("UPDATE settings SET value=? WHERE key='transfer_hold'").run(JSON.stringify({kind:'sort_batch',phase:'pending',cargo:[cargo]}));assert.equal(index.search('mending').items[0].in_transit,0);db.prepare("DELETE FROM settings WHERE key='transfer_hold'").run();
 const registry=require('../src/storage/chest-registry');registry.updateRole(1,'ignore');assert.equal(registry.list().find(c=>c.id===1).role,'ignore');assert.equal(index.locations(all.fingerprint).length,0);assert.equal(index.search().items[0].total,1);assert.equal(registry.addDiscovered({name:'Auto',x:1,y:64,z:2}).role,'ignore');registry.updateRole(1,'storage');assert.equal(index.locations(all.fingerprint).length,0);db.prepare("UPDATE chests SET last_scanned_at='2026-11-30' WHERE id=1").run();assert.equal(index.locations(all.fingerprint).length,1);
 delete require.cache[require.resolve(path.join(corePath,'src/database/database'))];openDb();assert.equal(index.search().total,1,'migration must not invalidate RC7 scans on each restart');
 }finally{Module._load=original;d.close()}
});
