require('./helpers/host');const {test}=require('node:test');
const assert=require('node:assert/strict');
// Isolate the controller from the real network and SQLite dependencies.
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const rows=new Map();
const db={prepare(sql){return {get(k){const key=sql.includes("'transfer_hold'")?'transfer_hold':k;return rows.has(key)?{value:rows.get(key)}:undefined;},run(k,v){if(sql.startsWith('INSERT'))rows.set(k,v);}};}};
const bot={health:20,food:12,entity:{position:{}},registry:{foodsByName:{bread:{foodPoints:5,saturation:6},golden_apple:{foodPoints:4,saturation:9}}},inventory:{items:()=>[{name:'golden_apple',count:1},{name:'bread',count:5}]},pathfinder:{setGoal(){}},clearControlStates(){},async equip(item){this.heldItem=item;},async consume(){eaten.push(this.heldItem.name);this.food=Math.min(20,this.food+5);}};
const eaten=[];
stub('../src/host/database',db);stub('../src/storage/chest-registry',{list:()=>[]});stub('../src/storage/inventory-index',{});stub('../src/bot/chest-interaction',{});stub('../src/storage/transfer',{fp:i=>i?.name});stub('../src/host/logger',{log(){}});stub('../src/host/connection',{getBot:()=>bot});
const food=require('../src/automation/food');
test('checkpoint waits for eating, excludes golden apples and resumes at full hunger',async()=>{await food.checkpoint(bot);assert.equal(bot.food,20);assert.deepEqual(eaten,['bread','bread']);assert.equal(food.getStatus().phase,'idle');});
test('settings persist and disabled auto-eat does not consume',async()=>{food.setSettings({...food.getSettings(),enabled:false});bot.food=5;await food.checkpoint(bot);assert.equal(bot.food,5);assert.equal(food.getSettings().enabled,false);});
test('existing transfer hold prevents consumption or restock',async()=>{food.setSettings({...food.getSettings(),enabled:true});rows.set('transfer_hold','pending');await assert.rejects(food.checkpoint(bot),/recovery required/);assert.equal(bot.food,5);rows.delete('transfer_hold');});

test('fresh database and hungry bot without any food chest do not deadlock discovery',async()=>{
 food.setSettings({...food.getSettings(),enabled:true});bot.food=12;
 const items=bot.inventory.items;bot.inventory.items=()=>[];
 try{await food.checkpoint(bot,{allowUnavailable:true});assert.equal(food.getStatus().phase,'waiting');assert.match(food.getStatus().message,/No allowed food/);assert.equal(bot.food,12);}finally{bot.inventory.items=items;}
});
