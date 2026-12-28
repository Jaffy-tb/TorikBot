// Each plugin works on its own: what it says about the others must be true to the plugins there
// are, and the chests picked on Your chests stand in for the dump chest.
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const dir=path.join(__dirname,'../../plugins');
const have=fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>fs.existsSync(path.join(dir,n,'package.json'))):[];
test('every plugin says what it needs, what it does more with, and what it does without them',{skip:!have.includes('storage')},()=>{
 for(const n of have){
  const about=JSON.parse(fs.readFileSync(path.join(dir,n,'package.json'))).torikbot;assert.ok(about?.title,`${n} has a title`);
  const named=[...(about.needs||[]),...(about.worksWith||[]),...Object.keys(about.without||{}).flatMap(k=>k.split(','))];
  for(const o of named)assert.ok(have.includes(o)&&o!==n,`${n} names ${o}`);
  for(const text of Object.values(about.without||{}))assert.ok(text.length>10,`${n} explains itself`);
 }
});
test('the picked chests stand in for the dump chest only while storage is not used',t=>{
 const chests=require('../src/shared/trade/chests'),before=globalThis.TorikBotShared;t.after(()=>{globalThis.TorikBotShared=before;});
 const db={prepare:()=>({get:()=>null,all:()=>[]})},at=[{id:1,x:10,y:64,z:10,pri:0}],api={putChests:()=>at,dumpName:()=>'My loot'};
 const spots=name=>chests.namedSpots(db,name).map(p=>p.x);
 globalThis.TorikBotShared={storage:{...api,basic:true}};
 assert.deepEqual(spots('dumpchest'),[10]);assert.deepEqual(spots('my loot'),[10]);assert.deepEqual(spots('Mending'),[],'a chest named for something else keeps its meaning');
 globalThis.TorikBotShared={storage:api};assert.deepEqual(spots('dumpchest'),[]);
});
