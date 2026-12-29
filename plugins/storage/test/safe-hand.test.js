// A full hotbar without food must not keep the bot out of every chest. The clicks run
// through the real window code, so a swap here does what it does in the game.
require('./helpers/host');const {test,beforeEach}=require('node:test');const assert=require('node:assert/strict');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
stub('../src/automation/food',{getSettings:()=>({exclusions:['golden_apple']})});
stub('../src/host/logger',{log(){}});
stub('../src/config/speed',{delay:()=>1,profile:()=>({}),report(){}});
let bot;stub('../src/host/connection',{getBot:()=>bot});
const registry=require('prismarine-registry')('1.21.4');
const Item=require('prismarine-item')(registry),windows=require('prismarine-windows')(registry);
const safe=require('../src/bot/safe-hand');
const item=(name,count=1)=>new Item(registry.itemsByName[name].id,count);
let clicks,ignore;
beforeEach(()=>{
 clicks=[];ignore=false;const inventory=windows.createWindow(0,'minecraft:inventory','Inventory');
 bot={registry,inventory,quickBarSlot:0,currentWindow:null,get heldItem(){return inventory.slots[36+this.quickBarSlot];},setQuickBarSlot(q){this.quickBarSlot=q;},
  async clickWindow(slot,mouseButton,mode){clicks.push([slot,mouseButton,mode]);if(!ignore)inventory.acceptClick({slot,mouseButton,mode,windowId:0,item:inventory.slots[slot]});}};
 for(let q=0;q<9;q++)inventory.updateSlot(36+q,item('cobblestone',12));
});
const fillMain=()=>{for(let s=9;s<36;s++)bot.inventory.updateSlot(s,item('dirt',12));};
const total=()=>bot.inventory.items().reduce((n,i)=>n+i.count,0);
test('full hotbar, room elsewhere: one stack moves out and the hand is empty',async()=>{
 const before=total();const q=await safe.select(bot);
 assert.equal(q,0);assert.equal(bot.heldItem,null);assert.equal(bot.inventory.slots[9].name,'cobblestone');
 assert.equal(total(),before);assert.equal(clicks.length,1);assert.equal(bot.inventory.selectedItem,null);
});
test('food in the rest of the inventory is swapped into the hand, also with every slot full',async()=>{
 fillMain();bot.inventory.updateSlot(20,item('bread',12));const before=total();
 await safe.select(bot);
 assert.equal(bot.heldItem.name,'bread');assert.equal(bot.inventory.slots[20].name,'cobblestone');assert.equal(total(),before);
});
test('a tool stays in the hotbar when another stack can move',async()=>{
 bot.inventory.updateSlot(36,item('diamond_pickaxe'));
 assert.equal(await safe.select(bot),1);assert.equal(bot.inventory.slots[36].name,'diamond_pickaxe');assert.equal(bot.heldItem,null);
});
test('every slot full without food, or a click the server ignores: still refuses to open',async()=>{
 ignore=true;await assert.rejects(safe.select(bot),/No safe hotbar slot/);
 ignore=false;clicks=[];fillMain();await assert.rejects(safe.select(bot),/No safe hotbar slot/);assert.equal(clicks.length,0);
});
test('no click while a container is open or something is on the cursor',async()=>{
 bot.currentWindow={};await assert.rejects(safe.select(bot),/No safe hotbar slot/);
 bot.currentWindow=null;bot.inventory.selectedItem=item('dirt');await assert.rejects(safe.select(bot),/No safe hotbar slot/);
 assert.equal(clicks.length,0);
});
test('a free hotbar slot is used without any click, as before',async()=>{
 bot.inventory.updateSlot(40,null);assert.equal(await safe.select(bot),4);assert.equal(clicks.length,0);
});
test('a pickup leaves one slot empty when the hand holds no food and the bot has none (1.28.3)',()=>{
 const w=bot.inventory,win={slots:w.slots.slice(9,45),inventoryStart:0,inventoryEnd:36},free=()=>safe.pickupSlots(bot,win).filter(s=>!win.slots[s]).length;
 assert.equal(free(),26,'27 empty, one kept');
 win.slots[27]=null;assert.equal(free(),27,'the empty hand is the kept slot');
 win.slots[27]=item('bread',12);assert.equal(free(),27,'food in the hand');
 win.slots[27]=item('dirt',12);win.slots[30]=item('bread',12);assert.equal(free(),27,'food elsewhere can be swapped in');
 win.slots[30]=item('golden_apple',12);assert.equal(free(),26,'excluded food does not count');
});
