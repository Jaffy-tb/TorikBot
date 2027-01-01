require('./helpers/host');const {test}=require('node:test');
const assert=require('node:assert/strict');
// Isolate the controller from the real network and SQLite dependencies.
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const rows=new Map();
const db={prepare(sql){return {get(k){const key=sql.includes("'transfer_hold'")?'transfer_hold':k;return rows.has(key)?{value:rows.get(key)}:undefined;},run(k,v){if(sql.startsWith('INSERT'))rows.set(k,v);}};}};
const bot={health:20,food:12,entity:{position:{}},registry:{foodsByName:{bread:{foodPoints:5,saturation:6},golden_apple:{foodPoints:4,saturation:9}}},inventory:{items:()=>[{name:'golden_apple',count:1},{name:'bread',count:5}]},pathfinder:{setGoal(){}},clearControlStates(){},async equip(item){this.heldItem=item;},async consume(){eaten.push(this.heldItem.name);this.food=Math.min(20,this.food+5);}};
const eaten=[];
stub('../src/host/database',db);stub('../src/storage/chest-registry',{list:()=>[]});const late={};const via=n=>(...a)=>late[n](...a);
stub('../src/storage/inventory-index',{});stub('../src/bot/chest-interaction',{openChest:via('openChest')});stub('../src/storage/transfer',{fp:i=>i?.name,...Object.fromEntries(['playerSlots','canCloseWindow','closeWindow','moveSlots'].map(n=>[n,via(n)]))});stub('../src/host/logger',{log(){}});stub('../src/host/connection',{getBot:()=>bot});
const food=require('../src/automation/food');
test('checkpoint waits for eating, excludes golden apples and resumes at full hunger',async()=>{await food.checkpoint(bot);assert.equal(bot.food,20);assert.deepEqual(eaten,['bread','bread']);assert.equal(food.getStatus().phase,'idle');});
test('settings persist and disabled auto-eat does not consume',async()=>{food.setSettings({...food.getSettings(),enabled:false});bot.food=5;await food.checkpoint(bot);assert.equal(bot.food,5);assert.equal(food.getSettings().enabled,false);});
test('existing transfer hold prevents consumption or restock',async()=>{food.setSettings({...food.getSettings(),enabled:true});rows.set('transfer_hold','pending');await assert.rejects(food.checkpoint(bot),/recovery required/);assert.equal(bot.food,5);rows.delete('transfer_hold');});

test('fresh database and hungry bot without any food chest do not deadlock discovery',async()=>{
 food.setSettings({...food.getSettings(),enabled:true});bot.food=12;
 const items=bot.inventory.items;bot.inventory.items=()=>[];
 try{await food.checkpoint(bot,{allowUnavailable:true});assert.equal(food.getStatus().phase,'waiting');assert.match(food.getStatus().message,/No allowed food/);assert.equal(bot.food,12);}finally{bot.inventory.items=items;}
});

// 1.29.19: a sort that failed right before a scan left its transfer open, and the bot went hungry with cooked mutton in its bag.
test('during a scan it eats from its bag beside an unfinished transfer, but nothing that belongs to it',async()=>{
 const items=bot.inventory.items,events=require('../src/automation/food');events.setSettings({...food.getSettings(),enabled:true});
 const open=cargo=>rows.set('transfer_hold',JSON.stringify({kind:'sort_batch',phase:'unknown',cargo}));
 try{
  bot.food=9;eaten.length=0;open([{fingerprint:'quartz',count:5,baseline:0}]);await food.checkpoint(bot,{allowUnavailable:true});assert.ok(eaten.length>0);assert.equal(bot.food,20);assert.ok(rows.has('transfer_hold'),'the transfer stays open');
  bot.food=9;eaten.length=0;open([{fingerprint:'bread',count:5,baseline:0}]);await food.checkpoint(bot,{allowUnavailable:true});assert.deepEqual(eaten,[]);assert.equal(bot.food,9);assert.equal(food.getStatus().phase,'waiting');
  rows.set('transfer_hold','pending');events.setSettings(food.getSettings());await food.checkpoint(bot,{allowUnavailable:true});assert.deepEqual(eaten,[],'a transfer nobody can read: hands off');
 }finally{rows.delete('transfer_hold');bot.inventory.items=items;}
});

// 1.29.26, live 2027-01-01: the Food chest was empty, and for hours every task of a base's storage bot failed with
// "Food unavailable after 60 seconds", also the refill of that Food chest.
const hungry=async(chests,fn)=>{
 const reg=require('../src/storage/chest-registry'),idx=require('../src/storage/inventory-index'),was={list:reg.list,prepare:db.prepare,items:bot.inventory.items};
 const bag=[],opened=[];bot.inventory.items=()=>bag.filter(i=>i.count>0);bot.food=8;eaten.length=0;bot.currentWindow=null;
 bot.consume=async function(){eaten.push(this.heldItem.name);this.heldItem.count--;this.food=Math.min(20,this.food+5);};
 reg.list=()=>chests;reg.recordDetectedName=(id)=>chests.find(c=>c.id===id);reg.updateScan=()=>{};idx.replaceChestContents=()=>{};db.transaction=f=>f;
 db.prepare=function(sql){if(/FROM chest_contents/.test(sql))return {all:id=>chests.find(c=>c.id===id).items.map(i=>({item_name:i.name}))};if(/UPDATE chests/.test(sql))return {run(){}};if(/^DELETE/.test(sql))return {run(){rows.delete('transfer_hold');}};return was.prepare.call(db,sql);};
 late.openChest=async(b,chest)=>{opened.push(chest.id);return {chest,title:'x',slots:[null,null],containerItems:()=>chest.items.filter(i=>i.count>0)};};
 Object.assign(late,{playerSlots:()=>[0],canCloseWindow:()=>true,closeWindow:async()=>{},moveSlots:async(b,w,from,to,n)=>{const i=w.containerItems()[0];i.count-=n;const got={name:i.name,count:n};w.slots[0]=got;bag.push(got);}});
 food.setSettings({...food.getSettings(),enabled:true,useStorage:false});
 try{await fn({bag,opened});}finally{reg.list=was.list;db.prepare=was.prepare;bot.inventory.items=was.items;}
};
test('no food anywhere: the work goes on at once, and the chests are not searched again at every step',()=>hungry([{id:1,role:'food',enabled:true,x:0,y:0,z:0,items:[]}],async({bag,opened})=>{
 bot.entity.position={x:0,y:0,z:0};const t=Date.now();
 await food.checkpoint(bot);assert.ok(Date.now()-t<500);assert.equal(bot.food,8);
 const n=opened.length;assert.equal(n,2);await food.checkpoint(bot);await food.checkpoint(bot);assert.equal(opened.length,n);
 bag.push({name:'bread',count:5});await food.checkpoint(bot);assert.equal(bot.food,20,'food that turns up in the bag is eaten right away');
}));
test('an empty Food chest and bread in a Storage chest: the bot eats that bread',()=>hungry([{id:1,role:'food',enabled:true,x:0,y:0,z:0,items:[]},{id:2,role:'storage',enabled:true,last_scanned_at:'x',x:0,y:0,z:0,items:[{name:'bread',count:40}]}],async()=>{
 await food.checkpoint(bot);assert.equal(bot.food,20);assert.ok(eaten.length>0);
}));
test('a transfer that has to be cleaned up first still stops a hungry bot',()=>hungry([],async()=>{
 rows.set('transfer_hold','pending');try{await assert.rejects(food.checkpoint(bot),/recovery required/);}finally{rows.delete('transfer_hold');}
}));
