// storage 1.27.0. TorikNet reports on 1.26.15: "Expected 11 bamboo, had 0", deposits whose counts
// didn't add up, and stacks counted as missing at the Drop-Off chest that turned up later as extra.
// After a quick run of shift-clicks the bot asked for the whole window, but that wait ended at the
// first whole-window packet, which could be a late answer to an earlier click, and a server pause
// longer than the 80 ms quiet wait let it read the window from before its last clicks. The fake
// server here answers in order, like the real one, with a slow tick after its first answer.
require('./helpers/host');const {test}=require('node:test');const assert=require('node:assert/strict');
const {EventEmitter,once}=require('node:events');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
let theBot=null,current=null;
stub('../src/host/logger',{log(){}});stub('../src/host/connection',{getBot:()=>theBot});
stub('../src/config/settings',{transferClickDelayMs:20,transferSyncTimeoutMs:1000,transferClickRetries:1});
// Opening a chest: the server tells nearby players how many have it open (the bot included).
stub('../src/bot/chest-interaction',{openChest:async(b,chest)=>{const s=current;s.client.emit('block_action',{location:{x:chest.x,y:chest.y,z:chest.z},byte1:1,byte2:s.viewers,blockId:1});b.currentWindow=s.w;return s.w;}});
require('../src/config/click-mode').useMode('modern');require('../src/config/speed').useMode('fast');
const transfer=require('../src/storage/transfer'),others=()=>require('../src/storage/others');
const item=(name,count)=>({name,count,stackSize:64});
const copy=i=>i?{...i}:null;
const CHEST=27,SIZE=63;
const inChest=slots=>slots.slice(0,CHEST).reduce((n,i)=>n+(i?.count||0),0);
const shown=slots=>slots.map(i=>i&&`${i.count} ${i.name}`);
// A shift-click moves the stack to the other part of the window (chest or bot), filling stacks first.
function shift(slots,s){
 const it=slots[s];if(!it)return;const [a,b]=s>=CHEST?[0,CHEST]:[CHEST,SIZE];let left=it.count;
 for(let i=a;i<b&&left;i++){const t=slots[i];if(t&&t.name===it.name&&t.count<64){const n=Math.min(64-t.count,left);t.count+=n;left-=n;}}
 for(let i=a;i<b&&left;i++)if(!slots[i]){slots[i]={...it,count:left};left=0;}
 slots[s]=left?{...it,count:left}:null;
}
// The server handles packets one at a time in the order they came, latencyMs after they came, and
// pauses lagMs after its first answer. It answers every click with the whole window (what a real
// server does for quick clicks that carry an old state id) and a statistics request with a
// statistics packet (unless stats is false). afterClick runs on the server after each click.
// A left click: picks the stack up, or puts the cursor's stack down (as much as fits).
function left(slots,cur,s){
 const it=slots[s];
 if(!cur){slots[s]=null;return it;}
 if(it&&it.name!==cur.name){slots[s]=cur;return it;}
 const n=Math.min(64-(it?.count||0),cur.count);slots[s]={...cur,count:(it?.count||0)+n};
 return cur.count>n?{...cur,count:cur.count-n}:null;
}
function world({latencyMs=70,lagMs=200,stats=true,viewers=1,afterClick=null,beforeClick=null}={}){
 const server=Array(SIZE).fill(null);
 const w={id:3,slots:Array(SIZE).fill(null),inventoryStart:CHEST,inventoryEnd:SIZE,selectedItem:null,
  containerItems(){return this.slots.slice(0,CHEST).filter(Boolean);},async close(){bot.currentWindow=null;}};
 const bot=new EventEmitter(),c=new EventEmitter(),counts={stats:0};
 let held=null,pauseUntil=0,handled=0,chain=Promise.resolve();
 const send=(name,data)=>{c.emit('packet',data,{name});c.emit(name,data,{name});};
 const wholeWindow=()=>{w.slots=server.map(copy);w.selectedItem=copy(held);send('window_items',{windowId:w.id,items:[]});bot.emit(`setWindowItems:${w.id}`);};
 c.write=(name,params)=>{
  const came=Date.now();if(name==='client_command')counts.stats++;
  chain=chain.then(async()=>{
   const d=Math.max(came+latencyMs,pauseUntil)-Date.now();if(d>0)await new Promise(r=>setTimeout(r,d));
   if(name==='window_click'){if(params.mode===1){shift(server,params.slot);afterClick?.(server);}
    else if(params.mode===0){beforeClick?.(server,params.slot);held=left(server,held,params.slot);afterClick?.(server,params.slot);}wholeWindow();}
   else if(name==='client_command'&&stats)send('statistics',{entries:[]});
   if(++handled===1)pauseUntil=Date.now()+lagMs;   // the slow tick
  });
 };
 Object.assign(bot,{_client:c,currentWindow:w,inventory:{slots:[],selectedItem:null},supportFeature:f=>f==='stateIdUsed',
  // Like Mineflayer: the click is applied to the bot's own copy straight away, then sent.
  async clickWindow(slot,button,mode){if(mode===1)shift(w.slots,slot);else if(mode===0)w.selectedItem=left(w.slots,w.selectedItem,slot);c.write('window_click',{windowId:w.id,stateId:7,slot,mouseButton:button,mode,changedSlots:[],cursorItem:null});},
  // Mineflayer's sync: an impossible click, then the first whole-window packet for this window.
  async _syncWindow(win){const synced=once(bot,`setWindowItems:${win.id}`);c.write('window_click',{windowId:win.id,stateId:-1,slot:-999,mouseButton:2,mode:5,changedSlots:[],cursorItem:null});await synced;}});
 theBot=bot;current={bot,w,server,client:c,viewers,counts,idle:()=>chain};
 return current;
}
function give(s,slots){for(const k of slots){s.w.slots[k]=item('stone',64);s.server[k]=item('stone',64);}}

test('after quick shift-clicks the window is read only once the server has answered every click',async()=>{
 const s=world();give(s,[27,28,29]);
 await transfer.shiftMany(s.bot,s.w,[27,28,29]);
 const seen=shown(s.w.slots);await s.idle();
 assert.equal(inChest(s.w.slots),192,'the server ends with all three stacks in the chest');
 assert.deepEqual(seen,shown(s.server),'what the bot read when shiftMany returned is what the server holds');
});
test('a server that never answers statistics requests still works, the older way, and is not asked again',async()=>{
 const s=world({stats:false});give(s,[27,28,29]);
 await transfer.shiftMany(s.bot,s.w,[27]);
 await transfer.shiftMany(s.bot,s.w,[28]);
 assert.equal(s.counts.stats,2);
 await transfer.shiftMany(s.bot,s.w,[29]);
 assert.equal(s.counts.stats,2,'no third statistics request after two went unanswered');
 const seen=shown(s.w.slots);await s.idle();
 assert.deepEqual(seen,shown(s.server));assert.equal(inChest(s.server),192);
});
test('a late statistics answer is never taken for a newer request, and requests from elsewhere keep their place',async()=>{
 const c=new EventEmitter();const sent=[];c.write=(n,p)=>sent.push([n,p]);
 const bot={_client:c,inventory:null,supportFeature:()=>false};theBot=bot;transfer.trackCursor(bot);
 const pending=p=>Promise.race([p.then(()=>'answered'),new Promise(r=>setTimeout(()=>r('waiting'),20))]);
 assert.equal(await transfer.statsBarrier(bot,30),false,'no answer in time');
 const second=transfer.statsBarrier(bot,2000);
 c.emit('statistics',{entries:[]});   // the late answer to the first request
 assert.equal(await pending(second),'waiting','the late answer is not taken for the second request');
 c.write('client_command',{actionId:'request_stats'});   // asked elsewhere (Mineflayer's creative mode does this)
 const third=transfer.statsBarrier(bot,2000);
 c.emit('statistics',{entries:[]});assert.equal(await second,true);
 c.emit('statistics',{entries:[]});   // the answer to the request from elsewhere
 assert.equal(await pending(third),'waiting','that answer is not taken for the third request');
 c.emit('statistics',{entries:[]});assert.equal(await third,true);
 assert.deepEqual(sent.map(([n,p])=>n+' '+p.actionId),Array(4).fill('client_command request_stats'));
});
// TorikNet: "the bot lost 64 and the chest gained 0" while the crafting bot took the same item out
// of the same chest. The server said 2 players had the chest open.
const chest={id:41,x:10,y:64,z:20,role:'storage',name:'Storage 41'};
const takeAll=server=>{for(let i=0;i<CHEST;i++)if(server[i]?.name==='stone')server[i]=null;};
test('a deposit into a chest someone else is taking from at the same time is counted as stored',async()=>{
 others()._list.length=0;
 const s=world({latencyMs:10,lagMs:0,viewers:2,afterClick:takeAll});give(s,[30]);
 const n=await transfer.withWindow(s.bot,chest,w=>transfer.depositCargo(s.bot,w,transfer.fp(item('stone',1)),64,0,false,true));
 await s.idle();
 assert.equal(n,64);assert.equal(s.server[30],null,'it left the bot');
 assert.equal(others().since(0,[41]).length,1,'remembered for sorting recovery');
});
test('the same missing items with nobody else at the chest still stop the deposit',async()=>{
 others()._list.length=0;
 const s=world({latencyMs:10,lagMs:0,viewers:1,afterClick:takeAll});give(s,[30]);
 await assert.rejects(transfer.withWindow(s.bot,chest,w=>transfer.depositCargo(s.bot,w,transfer.fp(item('stone',1)),64,0,false,true)),/the bot lost 64 and the chest gained 0/);
 await s.idle();assert.equal(others().since(0,[41]).length,0);
});
// TorikNet: "Server inventory verification failed at slot 9: expected slot/cursor counts 64/31, received
// 0/15; 90 cobbled_deepslate missing". At vanilla speed the bot puts one stack down at a time; a builder
// took from the slot just before the click landed, and the rest right after it.
const builder=()=>{let first=true;return {
 beforeClick(server,slot){if(slot<CHEST&&first&&server[slot]){first=false;server[slot].count-=12;}},
 afterClick(server,slot){if(slot<CHEST)server[slot]=null;}};};
const vanilla=async fn=>{const speed=require('../src/config/speed');speed.useMode('vanilla');try{await fn();}finally{speed.useMode('fast');}};
const stockSlot=(s,n)=>{s.w.slots[9]=item('stone',n);s.server[9]=item('stone',n);};
test('a slot someone else empties while the bot fills it is not a loss',()=>vanilla(async()=>{
 others()._list.length=0;
 const s=world({latencyMs:5,lagMs:0,viewers:2,...builder()});stockSlot(s,30);give(s,[30]);
 const n=await transfer.withWindow(s.bot,chest,w=>transfer.depositCargo(s.bot,w,transfer.fp(item('stone',1)),64,0));
 await s.idle();
 assert.equal(n,64);assert.equal(s.w.selectedItem,null);
 assert.equal(s.server.slice(CHEST).reduce((k,i)=>k+(i?.count||0),0),0,'all of it left the bot');
}));
test('with nobody else at the chest the same missing items still stop it',()=>vanilla(async()=>{
 const s=world({latencyMs:5,lagMs:0,viewers:1,...builder()});stockSlot(s,30);give(s,[30]);
 await assert.rejects(transfer.withWindow(s.bot,chest,w=>transfer.depositCargo(s.bot,w,transfer.fp(item('stone',1)),64,0)),/stone missing; reconcile/);
 await s.idle();
}));
test("someone else at the chest doesn't hide items missing from the bot itself",()=>vanilla(async()=>{
 const b=builder(),s=world({latencyMs:5,lagMs:0,viewers:2,beforeClick:b.beforeClick,afterClick(server,slot){b.afterClick(server,slot);if(slot<CHEST)server[31]=null;}});
 stockSlot(s,30);give(s,[30,31]);
 await assert.rejects(transfer.withWindow(s.bot,chest,w=>transfer.depositCargo(s.bot,w,transfer.fp(item('stone',1)),64,64)),/64 stone missing; reconcile/);
 await s.idle();
}));
test('a barrel never says how many have it open: a take another bot reported counts',()=>vanilla(async()=>{
 others()._list.length=0;
 const b=builder(),s=world({latencyMs:5,lagMs:0,viewers:0,beforeClick:b.beforeClick,afterClick(server,slot){b.afterClick(server,slot);others().note(41,'building');}});
 stockSlot(s,30);give(s,[30]);
 const n=await transfer.withWindow(s.bot,chest,w=>transfer.depositCargo(s.bot,w,transfer.fp(item('stone',1)),64,0));
 await s.idle();assert.equal(n,64);others()._list.length=0;
}));
// Classic Drop-Off handling is the default, and the mode of the bot that sent the reports.
const classic=async fn=>{const m=require('../src/config/click-mode');m.useMode('classic');try{await vanilla(fn);}finally{m.useMode('modern');}};
const deposit=(s,amount=64,own=0)=>transfer.withWindow(s.bot,chest,w=>transfer.depositCargo(s.bot,w,transfer.fp(item('stone',1)),amount,own));
test('classic mode: a slot someone else empties while the bot fills it is not a loss',()=>classic(async()=>{
 others()._list.length=0;
 const s=world({latencyMs:5,lagMs:0,viewers:2,...builder()});stockSlot(s,30);give(s,[30]);
 assert.equal(await deposit(s),64);await s.idle();
 assert.equal(s.server.slice(CHEST).reduce((k,i)=>k+(i?.count||0),0),0,'all of it left the bot');
}));
test('classic mode: a slot someone else fills just before the click is planned again',()=>classic(async()=>{
 others()._list.length=0;let first=true;
 const s=world({latencyMs:5,lagMs:0,viewers:2,beforeClick(server,slot){if(slot<CHEST&&first&&server[slot]){first=false;server[slot].count+=12;}}});stockSlot(s,30);give(s,[30]);
 assert.equal(await deposit(s),64);await s.idle();
 assert.equal(inChest(s.server),30+12+64);assert.equal(s.server.slice(CHEST).filter(Boolean).length,0);
}));
test('classic mode: items someone else adds elsewhere in the chest meanwhile are not a failed deposit',()=>classic(async()=>{
 others()._list.length=0;let first=true;
 const s=world({latencyMs:5,lagMs:0,viewers:2,afterClick(server,slot){if(slot<CHEST&&first){first=false;server[20]=item('stone',12);}}});give(s,[30]);
 assert.equal(await deposit(s),64);await s.idle();assert.equal(inChest(s.server),76);
}));
test('classic mode: with nobody else at the chest it stops, and says when nothing is missing',()=>classic(async()=>{
 others()._list.length=0;
 const a=world({latencyMs:5,lagMs:0,viewers:1,...builder()});stockSlot(a,30);give(a,[30]);
 await assert.rejects(deposit(a),/76 stone missing; reconcile/);await a.idle();
 let first=true;const b=world({latencyMs:5,lagMs:0,viewers:1,beforeClick(server,slot){if(slot<CHEST&&first&&server[slot]){first=false;server[slot].count+=12;}}});stockSlot(b,30);give(b,[30]);
 await assert.rejects(deposit(b),/nothing was lost; reconcile/);await b.idle();
}));
test("classic mode: someone else at the chest doesn't hide items missing from the bot itself",()=>classic(async()=>{
 const b=builder(),s=world({latencyMs:5,lagMs:0,viewers:2,beforeClick:b.beforeClick,afterClick(server,slot){b.afterClick(server,slot);if(slot<CHEST)server[31]=null;}});
 stockSlot(s,30);give(s,[30,31]);
 await assert.rejects(deposit(s,64,64),/64 stone missing; reconcile/);await s.idle();
}));
