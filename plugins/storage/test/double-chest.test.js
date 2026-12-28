const {corePath}=require('./helpers/host');const path=require('node:path');
const {test}=require('node:test');const assert=require('node:assert/strict');const Module=require('module');
const placement=require('../src/storage/placement');

test('double chest halves merge into one row; homes follow; discovery returns the existing chest',()=>{
 const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(':memory:');const shim={prepare:s=>d.prepare(s),exec:s=>d.exec(s),pragma:s=>d.exec('PRAGMA '+s),transaction:fn=>(...a)=>{d.exec('BEGIN');try{const v=fn(...a);d.exec('COMMIT');return v;}catch(e){d.exec('ROLLBACK');throw e;}}};
 const original=Module._load;Module._load=function(request,parent,...rest){if(request==='better-sqlite3')return function(){return shim};if(request==='../config/settings')return {dbPath:'/tmp/torik-organize-test/db',storageMinY:0};if(request==='../host/connection')return {getBot:()=>null};return original.call(this,request,parent,...rest);};
 try{
  const db=require(path.join(corePath,'src/database/database'));const id=require.resolve('../src/host/database');require.cache[id]={id,filename:id,loaded:true,exports:db};require('../src/database/schema').migrate(db);
  const registry=require('../src/storage/chest-registry');
  const a=registry.addDiscovered({name:'A',x:10,y:64,z:5});const b=registry.addDiscovered({name:'B',x:11,y:64,z:5});
  assert.equal(registry.list().length,2);
  placement.rememberHome('stone',b.id);
  registry.updateScan(a.id,54);
  assert.equal(registry.mergeInto(a.id,[{x:11,y:64,z:5}]),1);
  assert.deepEqual(registry.list().map(c=>c.id),[a.id]);
  assert.equal(db.prepare('SELECT chest_id FROM item_homes WHERE item_name=?').get('cat:Stone & building').chest_id,a.id);
  const again=registry.addDiscovered({name:'B again',x:11,y:64,z:5,halves:[{x:10,y:64,z:5},{x:11,y:64,z:5}]});
  assert.equal(again.id,a.id);assert.equal(registry.list().length,1);
  // An existing valid home is kept.
  const c=registry.addDiscovered({name:'C',x:20,y:64,z:5});placement.rememberHome('stone',c.id);
  assert.equal(db.prepare('SELECT chest_id FROM item_homes WHERE item_name=?').get('cat:Stone & building').chest_id,a.id);
  // A hold blocks merging so journals keep valid chest ids.
  db.prepare("INSERT INTO settings(key,value) VALUES('transfer_hold','{}')").run();
  const e2=registry.addDiscovered({name:'D',x:21,y:64,z:5});assert.equal(registry.mergeInto(c.id,[{x:21,y:64,z:5}]),0);assert.ok(registry.list().some(x=>x.id===e2.id));
 }finally{Module._load=original;}
});
