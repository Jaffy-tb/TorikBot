require('./helpers/host');const {test}=require('node:test');const assert=require('node:assert/strict');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
stub('../src/host/logger',{log(){}});let theBot;stub('../src/host/connection',{getBot:()=>theBot});stub('../src/config/settings',{transferClickDelayMs:20,transferSyncTimeoutMs:200,transferClickRetries:1});
const {depositCargo,fp}=require('../src/storage/transfer');
const item=(name,count)=>({name,count,stackSize:64});
test('a dropped item picked up mid-deposit does not abort sorting',async()=>{
 const slots=[null,null,null,item('stone',30),null];
 const w={slots,inventoryStart:3,inventoryEnd:5,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot={currentWindow:w,supportFeature:()=>true,async _syncWindow(){},async clickWindow(slot,button){const old=w.slots[slot],cur=w.selectedItem;
  if(!cur){w.selectedItem=old;w.slots[slot]=null;return;}
  if(!old){if(button===1){w.slots[slot]={...cur,count:1};cur.count--;if(!cur.count)w.selectedItem=null;}else{w.slots[slot]=cur;w.selectedItem=null;}return;}
  const n=Math.min(button===1?1:cur.count,64-old.count);old.count+=n;cur.count-=n;if(!cur.count)w.selectedItem=null;}};
 theBot=bot;
 // 5 ms in (before the first click), the bot picks up 4 stone from the ground into the same stack.
 setTimeout(()=>{w.slots[3]={...w.slots[3],count:34};},5);
 const f=fp(item('stone',1));
 const n=await depositCargo(bot,w,f,30,0,false,true);
 assert.equal(n,30);
 // Whole stacks go in (1.14.1): the 4 picked-up stone share the stack, so they go in too.
 assert.equal(w.slots.slice(0,3).reduce((a,i)=>a+(i?.count||0),0),34);
 assert.equal(w.slots[3]?.count||0,0);
});
// The owner (storage 1.20.0): "Confirmed delivered 11/128; Slot 55 changed before click" — the
// target bot slot filled (ground pickup) while the cursor held the delivery stack.
function clicker(w){return {currentWindow:w,supportFeature:()=>true,async _syncWindow(){},async clickWindow(slot,button){const old=w.slots[slot],cur=w.selectedItem;
  if(!cur){w.selectedItem=old;w.slots[slot]=null;return;}
  if(!old){if(button===1){w.slots[slot]={...cur,count:1};cur.count--;if(!cur.count)w.selectedItem=null;}else{w.slots[slot]=cur;w.selectedItem=null;}return;}
  if(old.name!==cur.name){w.slots[slot]=cur;w.selectedItem=old;return;}
  const n=Math.min(button===1?1:cur.count,64-old.count);old.count+=n;cur.count-=n;if(!cur.count)w.selectedItem=null;}};}
test('a target slot that fills while the cursor holds cargo is skipped, not a failure',async()=>{
 const {moveSlots}=require('../src/storage/transfer');
 const w={slots:[item('stone',40),null,null,null,null,null],inventoryStart:3,inventoryEnd:6,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot=clicker(w);theBot=bot;const f=fp(item('stone',1));
 // Right after the pickup click (cursor full), a dirt block lands in the first target.
 const orig=bot.clickWindow;let first=true;bot.clickWindow=async(...a)=>{await orig(...a);if(first){first=false;setTimeout(()=>{w.slots[3]=item('dirt',1);},2);}};
 await moveSlots(bot,w,0,[3,4,5],40,f);
 assert.equal(w.slots[3].name,'dirt');assert.equal(w.slots[4].name,'stone');assert.equal(w.slots[4].count,40);
 assert.equal(w.selectedItem,null);assert.equal(w.slots[0],null);
});
test('a remainder goes back to another chest slot if its own slot changed',async()=>{
 const {moveSlots}=require('../src/storage/transfer');
 const w={slots:[item('stone',40),null,null,null,null,null],inventoryStart:3,inventoryEnd:6,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot=clicker(w);theBot=bot;const f=fp(item('stone',1));
 const orig=bot.clickWindow;let n=0;bot.clickWindow=async(...a)=>{await orig(...a);if(++n===2)setTimeout(()=>{w.slots[0]=item('dirt',5);},2);};
 await moveSlots(bot,w,0,[3,4,5],10,f);
 assert.equal(w.slots[3].count,10);assert.equal(w.slots[0].name,'dirt');assert.equal(w.slots[1].name,'stone');assert.equal(w.slots[1].count,30);assert.equal(w.selectedItem,null);
});
// The owner (1.20.1): "Confirmed delivered 0/54; Slot 54 changed before click" — the server moved
// the held stack into the first empty bot slot on its own before the placement click.
test('a held stack the server moves into the bot is reconciled, not a failure',async()=>{
 const {moveSlots}=require('../src/storage/transfer');
 const w={slots:[item('stone',40),null,null,null,null,null],inventoryStart:3,inventoryEnd:6,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot=clicker(w);theBot=bot;const f=fp(item('stone',1));
 let syncs=0;bot._syncWindow=async()=>{if(++syncs===1)setTimeout(()=>{w.slots[3]=w.selectedItem;w.selectedItem=null;},5);};
 await assert.rejects(moveSlots(bot,w,0,[3,4,5],40,f),e=>e.code==='REPLAN');
 assert.equal(w.slots[3].count,40);assert.equal(w.selectedItem,null);
});
test('the same held-stack move with an item missing still stops',async()=>{
 const {moveSlots}=require('../src/storage/transfer');
 const w={slots:[item('stone',40),null,null,null,null,null],inventoryStart:3,inventoryEnd:6,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot=clicker(w);theBot=bot;const f=fp(item('stone',1));
 let syncs=0;bot._syncWindow=async()=>{if(++syncs===1)setTimeout(()=>{w.slots[3]={...w.selectedItem,count:30};w.selectedItem=null;},5);};
 await assert.rejects(moveSlots(bot,w,0,[3,4,5],40,f),e=>/10 stone missing/.test(e.message)&&e.code!=='REPLAN');
});
// The owner (1.24.4, storage helper): "Server inventory synchronization timed out at slot 38;
// no further clicks sent". An unanswered sync request is asked again before giving up.
test('an unanswered sync request is sent again instead of stopping the transfer',async()=>{
 const {moveSlots}=require('../src/storage/transfer');
 const w={slots:[item('stone',40),null,null,null,null,null],inventoryStart:3,inventoryEnd:6,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot=clicker(w);theBot=bot;const f=fp(item('stone',1));
 let syncs=0;bot._syncWindow=()=>++syncs===1?new Promise(()=>{}):Promise.resolve();
 await moveSlots(bot,w,0,[3,4,5],40,f);
 assert.ok(syncs>=2);assert.equal(w.slots[3].count,40);assert.equal(w.selectedItem,null);
});
test('a server that never answers still stops after the last try',async()=>{
 const {moveSlots}=require('../src/storage/transfer');
 const w={slots:[item('stone',40),null,null,null,null,null],inventoryStart:3,inventoryEnd:6,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot=clicker(w);theBot=bot;const f=fp(item('stone',1));
 let syncs=0;bot._syncWindow=()=>{syncs++;return new Promise(()=>{});};
 await assert.rejects(moveSlots(bot,w,0,[3,4,5],40,f),/synchronization timed out/);
 assert.equal(syncs,3);
});
// 1.29.22, live 2026-12-31: "Bot inventory deposit verification failed" after a click the server applied late.
// The last stack was 23 carrots to store and 16 the bot keeps to eat; 35 of the 39 went in at once.
test('own food that goes in with the last stack is counted, also when that click went differently',async()=>{
 const w={slots:[item('carrot',29),null,null,item('carrot',39),null],inventoryStart:3,inventoryEnd:5,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot=clicker(w);theBot=bot;const f=fp(item('carrot',1)),entry={count:23,baseline:16};
 let syncs=0;bot._syncWindow=async()=>{if(++syncs===1)setTimeout(()=>{w.slots[0]=item('carrot',64);w.selectedItem=item('carrot',4);},5);};
 const n=await depositCargo(bot,w,f,23,16,false,true,entry);entry.count-=n;
 const bag=w.slots.slice(3).reduce((a,i)=>a+(i?.count||0),0);assert.equal(n,23);assert.equal(bag,4);assert.equal(entry.baseline+entry.count,bag);assert.equal(w.selectedItem,null);
});
// "Slot 60 changed before click; reconcile before retrying". The server answered the bot's
// check before it had dealt with the click, so the bot meant to click again; the click's result came in between.
test('a pickup click the server applies late, just before it would be repeated, counts as that click',async()=>{
 const w={slots:[null,null,null,item('stone',40),null],inventoryStart:3,inventoryEnd:5,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot=clicker(w);theBot=bot;const f=fp(item('stone',1)),click=bot.clickWindow;let first=true,late=false,clicks=0;
 bot.clickWindow=async(...a)=>{clicks++;if(first){first=false;late=true;return;}await click(...a);};
 bot._syncWindow=async()=>{if(late){late=false;setTimeout(()=>click(3,0),10);}};
 const n=await depositCargo(bot,w,f,40,0,false,true);
 assert.equal(n,40);assert.equal(w.slots[0].count,40);assert.equal(w.slots[3],null);assert.equal(w.selectedItem,null);assert.equal(clicks,2);
});
// 1.29.23, live 2026-12-31: "Server did not apply click at slot 60; retrying", then "Slot 60 changed before
// click; reconcile before retrying": the server carried the first try out after all, only late.
const lateWorld=()=>{
 const w={slots:[null,null,null,item('stone',40),null,null],inventoryStart:3,inventoryEnd:6,selectedItem:null,containerItems(){return this.slots.slice(0,3).filter(Boolean);}};
 const bot=clicker(w);theBot=bot;const total=()=>[...w.slots,w.selectedItem].reduce((n,i)=>n+(i?.count||0),0);
 return {w,bot,total,f:fp(item('stone',1))};
};
const inClassic=async fn=>{const m=require('../src/config/click-mode');m.useMode('classic');try{await fn();}finally{m.useMode(null);}};
test('a click the server carries out late, before the second try, is planned again',()=>inClassic(async()=>{
 const {w,bot,total,f}=lateWorld(),click=bot.clickWindow;let first=true;
 bot.clickWindow=async(...a)=>{if(first){first=false;setTimeout(()=>click(...a),45);return;}return click(...a);};
 assert.equal(await depositCargo(bot,w,f,40,0,false,true),40);
 assert.equal(w.slots.slice(0,3).reduce((n,i)=>n+(i?.count||0),0),40);assert.equal(total(),40);assert.equal(w.selectedItem,null);
}));
test('a click the server carries out late, after the second try, is planned again',()=>inClassic(async()=>{
 const {w,bot,total,f}=lateWorld(),click=bot.clickWindow;let n=0;
 // The late first try and the second one cancel out: the stack is back in the bag when the bot goes to put it down.
 bot.clickWindow=async(...a)=>{n++;if(n===1)return;if(n===3){w.slots[3]=w.selectedItem;w.selectedItem=null;return;}return click(...a);};
 assert.equal(await depositCargo(bot,w,f,40,0,false,true),40);
 assert.equal(w.slots.slice(0,3).reduce((n,i)=>n+(i?.count||0),0),40);assert.equal(total(),40);assert.equal(w.selectedItem,null);
}));
test('items that go missing with a late click still stop the bot',()=>inClassic(async()=>{
 const {w,bot,f}=lateWorld();let first=true;
 bot.clickWindow=async()=>{if(first){first=false;setTimeout(()=>{w.slots[3]=null;w.selectedItem=item('stone',30);},45);}};
 await assert.rejects(depositCargo(bot,w,f,40,0,false,true),/10 stone missing/);
}));
