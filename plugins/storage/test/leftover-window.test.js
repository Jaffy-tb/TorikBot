// 1.29.14: a window left open, or an item left on the cursor, must not keep the queue from starting anything.
const {fakeCtx}=require('./helpers/host');
const {test,beforeEach}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);');
let bot=null,active=[],queued=[],lane={},paused=false;const handlers=new Map();
stub('../src/host/database',db);stub('../src/host/logger',{log(){}});
stub('../src/host/connection',{getBot:()=>bot,getState:()=>({status:'online'})});
stub('../src/host/tasks',{...fakeCtx.tasks,lanes:()=>[lane],automationPaused:()=>paused,register:(t,h,o)=>handlers.set(t,{h,o}),
 active:types=>active.filter(t=>types==null||[].concat(types).includes(t.type)),enqueue:(type,payload,opts)=>{queued.push([type,opts]);active.push({id:9,type,status:'queued',pin:opts?.botId??null});}});
stub('../src/config/settings',{transferClickDelayMs:0,transferSyncTimeoutMs:500,transferClickRetries:0});
const leftover=require('../src/automation/leftover-window'),tasks=require('../src/plugin/tasks');
const item=(name,count)=>({name,count,stackSize:64});
function make({type='minecraft:generic_9x3',cursor=null,window=true,slots}={}){
 const s=slots||Array(63).fill(null),b={closed:0,written:[],inventory:{slots:Array(46).fill(null),selectedItem:window?null:cursor}};
 if(window)b.currentWindow={id:4,type,slots:s,inventoryStart:27,inventoryEnd:63,selectedItem:cursor};
 b.closeWindow=w=>{b.closed++;if(b.currentWindow===w)b.currentWindow=null;};
 return b;
}
let clock=0;const realNow=Date.now;
const at=(ms,fn)=>{clock+=ms;const now=1e12+clock;Date.now=()=>now;try{return fn();}finally{Date.now=realNow;}};
beforeEach(()=>{active=[];queued=[];paused=false;clock+=1e6;lane={botId:1,primary:true,online:true,busy:false};db.exec('DELETE FROM settings');});

test('a window nobody touches while the bot has nothing to do is closed after 10 s, also with automatic work paused',async()=>{
 bot=make();paused=true;tasks.registerTasks();
 at(0,tasks.tick);at(9000,tasks.tick);assert.deepEqual(queued,[]);
 bot.currentWindow.slots[3]=item('stone',64);   // others filling the chest don't matter
 at(1500,tasks.tick);assert.deepEqual(queued.map(q=>q[0]),['close_window']);
 at(2000,tasks.tick);assert.equal(queued.length,1,'asked for once');
 const {h,o}=handlers.get('close_window');assert.equal(o.allowOpenWindow,true);assert.equal(o.priority,0);
 await h();assert.equal(bot.closed,1);assert.equal(bot.currentWindow,null);
});
test('a window in use is left alone: a task running, items moving, a new window, or an unresolved transfer',()=>{
 bot=make();at(0,tasks.tick);lane.busy=true;at(20000,tasks.tick);lane.busy=false;at(100,tasks.tick);at(5000,tasks.tick);assert.deepEqual(queued,[]);
 bot.currentWindow.slots[30]=item('dirt',5);at(6000,tasks.tick);at(9000,tasks.tick);assert.deepEqual(queued,[]);
 bot.currentWindow={...bot.currentWindow,id:5};at(5000,tasks.tick);at(9000,tasks.tick);assert.deepEqual(queued,[]);
 db.prepare("INSERT INTO settings VALUES('transfer_hold','{\"kind\":\"sort_batch\",\"restarted\":true,\"restartAttempts\":3}')").run();paused=true;
 at(60000,tasks.tick);assert.deepEqual(queued,[]);
});
test('a villager or anvil window gets a minute',()=>{
 for(const type of ['minecraft:merchant','minecraft:anvil']){bot=make({type});at(0,()=>assert.equal(leftover.stuck(bot),false));at(30000,()=>assert.equal(leftover.stuck(bot),false));at(31000,()=>assert.equal(leftover.stuck(bot),true));}
});
test('an item on the cursor is put away before the window closes; with no room the window stays open',async()=>{
 const t=require('../src/storage/transfer'),real=t.putAwayCursor;
 try{
  bot=make({cursor:item('diamond',3)});const order=[];
  t.putAwayCursor=async(b,w)=>{order.push('put away');w.selectedItem=null;};const close=bot.closeWindow;bot.closeWindow=w=>{order.push('close');close(w);};
  await leftover.close(bot);assert.deepEqual(order,['put away','close']);
  bot=make({cursor:item('diamond',3)});t.putAwayCursor=async()=>{throw Error('no free slot');};
  await assert.rejects(leftover.close(bot),/no free slot/);assert.equal(bot.closed,0);assert.equal(bot.currentWindow.selectedItem.count,3);
 }finally{t.putAwayCursor=real;}
});
test('an item on the cursor with no window goes back into the inventory, never when it would be dropped',async()=>{
 bot=make({window:false,cursor:item('diamond',3)});bot._client={write:(n,p)=>bot.written.push([n,p.windowId])};
 bot._syncWindow=async inv=>{inv.slots[9]=item('diamond',3);inv.selectedItem=null;};
 await leftover.close(bot);assert.deepEqual(bot.written,[['close_window',0]]);assert.equal(bot.inventory.slots[9].count,3);
 bot=make({window:false,cursor:item('diamond',3)});bot._client={write:(n,p)=>bot.written.push([n,p.windowId])};bot.inventory.slots.fill(item('dirt',64));
 await assert.rejects(leftover.close(bot),/inventory is full/);assert.deepEqual(bot.written,[]);
});
