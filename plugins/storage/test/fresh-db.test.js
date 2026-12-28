const {corePath}=require('./helpers/host');const path=require('node:path');
// Core creates its tables; the plugin then runs its own schema on the same connection.
function openDb(){const db=require(path.join(corePath,'src/database/database'));const id=require.resolve('../src/host/database');require.cache[id]={id,filename:id,loaded:true,exports:db};require('../src/database/schema').migrate(db);return db;}
const {test}=require('node:test');const assert=require('node:assert/strict');const Module=require('module');
test('fresh database initializes progress, roles, settings and empty inventory',()=>{
 const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(':memory:');const shim={prepare:s=>d.prepare(s),exec:s=>d.exec(s),pragma:s=>d.exec('PRAGMA '+s),transaction:fn=>(...a)=>{d.exec('BEGIN');try{const v=fn(...a);d.exec('COMMIT');return v;}catch(e){d.exec('ROLLBACK');throw e;}}};
 const original=Module._load;Module._load=function(request,parent,...rest){if(request==='better-sqlite3')return function(){return shim};if(request==='../config/settings')return {dbPath:'/tmp/minecraft-storage-rc18-fresh/db',storageMinY:-64};if(request==='../host/connection')return {getBot:()=>null};return original.call(this,request,parent,...rest);};
 try{const db=openDb();const registry=require('../src/storage/chest-registry');const index=require('../src/storage/inventory-index');assert.equal(registry.list().length,0);assert.equal(index.totals().total_items,0);assert.ok(db.prepare('PRAGMA table_info(tasks)').all().some(c=>c.name==='progress'));assert.equal(db.prepare("SELECT value FROM settings WHERE key='item_identity_version'").get().value,'2');const c=registry.addDiscovered({name:'Auto chest',x:-1000,y:64,z:-2000});assert.equal(c.role_manual,0);assert.equal(registry.recordDetectedName(c.id,'Bot Food').role,'food');
  const b=registry.addDiscovered({name:'Auto barrel 1,64,1',x:1,y:64,z:1}),sh=registry.addDiscovered({name:'Auto red_shulker_box 2,64,2',x:2,y:64,z:2});
  const get=id=>registry.list().find(x=>x.id===id);
  assert.equal(get(b.id).kind,'barrel');assert.equal(get(sh.id).kind,'shulker_box');assert.equal(get(b.id).enabled,1);
  registry.setContainerTypes({barrel:false});assert.equal(get(b.id).enabled,0);assert.equal(get(b.id).kindDisabled,true);assert.equal(get(sh.id).enabled,1);
  registry.updateRole(b.id,'dropoff');assert.equal(get(b.id).enabled,1,'other roles are not affected');
  registry.setContainerTypes({barrel:true});
 }finally{Module._load=original;d.close();}
});
