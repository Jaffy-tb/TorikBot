require('./helpers/host');const {test,beforeEach}=require('node:test');const assert=require('node:assert/strict');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const rows=new Map(), snapshots=new Map();let containers,player,opens,inject,swap,lose,closeCount,registered,roles,clicks,serverSync,serverBefore,syncs;
const chest=(id,role)=>({id,role,x:id,y:64,z:0,enabled:1,name:role+' '+id});const source=chest(1,'dropoff'),dest=chest(2,'storage'),dest2=chest(3,'storage');
const item=(name,count)=>({name,count,stackSize:64});const copy=i=>i?{...i}:null;
const bot={entity:{position:{x:0,y:64,z:0}},registry:{},currentWindow:null,inventory:{},supportFeature:f=>f==='stateIdUsed',async _syncWindow(w){syncs++;if(serverSync)await serverSync(w);}};
const db={transaction:fn=>(...args)=>fn(...args),prepare(sql){return {get:()=>rows.has('transfer_hold')?{value:rows.get('transfer_hold')}:undefined,run(...a){const value=sql.startsWith('INSERT')&&a.length>1?a[1]:a[0];if(sql.startsWith('INSERT')||sql.startsWith('UPDATE settings'))rows.set('transfer_hold',value);if(sql.startsWith('DELETE'))rows.delete('transfer_hold');}};}};
stub('../src/host/database',db);stub('../src/storage/chest-registry',{list:()=>registered,recordDetectedName:id=>{const c=registered.find(x=>x.id===id);if(roles[id]){c.role=roles[id];}return {...c};},updateScan(){}});stub('../src/storage/inventory-index',{locations:()=>[],replaceChestContents:(id,items)=>snapshots.set(id,items.map(copy))});stub('../src/host/logger',{log(){}});stub('../src/host/connection',{getBot:()=>bot});stub('../src/automation/food',{checkpoint:async()=>{},getSettings:()=>({enabled:true,threshold:16,exclusions:['golden_apple','enchanted_golden_apple'],useStorage:false})});stub('../src/config/settings',{dropBatchWaitMs:15,transferClickDelayMs:0,transferSyncTimeoutMs:50,transferClickRetries:1});
let refuse=null;   // c => an Error to fail opening chest c (the bot can't get to it), or null
stub('../src/bot/chest-interaction',{openChest:async(b,c)=>{
 if(refuse){const e=refuse(c);if(e)throw e;}
 opens.push(c.id);if(c.id===2&&swap){player.reverse();swap=false;}if(c.id===2&&lose){player[0]=null;lose=false;}
 const slots=[...containers[c.id].map(copy),...player.map(copy)];const start=containers[c.id].length;
 const w={slots,inventoryStart:start,inventoryEnd:slots.length,selectedItem:cursorOnOpen?(()=>{const c=cursorOnOpen;cursorOnOpen=null;return c;})():null,title:'Chest',containerItems(){return this.slots.slice(0,start).map((i,s)=>i?{...i,slot:s}:null).filter(Boolean);},async close(){if(this.selectedItem&&!this.selectedItem.ghost){const k=this.slots.findIndex((x,i)=>i>=start&&!x);if(k>=0)this.slots[k]=this.selectedItem;this.selectedItem=null;}containers[c.id]=this.slots.slice(0,start).map(copy);player=this.slots.slice(start).map(copy);bot.currentWindow=null;closeCount++;}};bot.currentWindow=w;return w;
}});
let ground=null,cursorOnOpen=null;   // {chance, rnd, added:Map}: the bot picks up dropped items at random moments
function groundPickup(w){
 if(!ground||ground.rnd()>=ground.chance)return;
 const name=['stone','bread','stick'][Math.floor(ground.rnd()*3)],n=1+Math.floor(ground.rnd()*5);
 let s=-1;for(let i=w.inventoryStart;i<w.slots.length;i++)if(w.slots[i]?.name===name&&w.slots[i].count+n<=64){s=i;break;}
 if(s<0)for(let i=w.inventoryStart;i<w.slots.length;i++)if(!w.slots[i]){s=i;break;}
 if(s<0)return;
 w.slots[s]=w.slots[s]?{...w.slots[s],count:w.slots[s].count+n}:item(name,n);ground.added.set(name,(ground.added.get(name)||0)+n);
}
bot.clickWindow=async function(slot,button,mode){try{return await clickInner.call(this,slot,button,mode);}finally{if(this.currentWindow)groundPickup(this.currentWindow);}};
const clickInner=async function(slot,button,mode){clicks.push([this.currentWindow?.inventoryStart,slot,button]);const w=this.currentWindow,old=w.slots[slot],cur=w.selectedItem;serverBefore={slots:w.slots.map(copy),cursor:copy(cur)};if(mode===1&&old&&slot>=w.inventoryStart){let left=old.count;const lim=old.stackSize||64;for(let k=0;k<w.inventoryStart&&left;k++){const t=w.slots[k];if(t&&t.name===old.name&&t.count<lim){const m=Math.min(lim-t.count,left);t.count+=m;left-=m;}}for(let k=0;k<w.inventoryStart&&left;k++){if(!w.slots[k]){w.slots[k]={...old,count:left};left=0;}}w.slots[slot]=left?{...old,count:left}:null;return;}
 if(mode===1){if(old&&slot<w.inventoryStart){let left=old.count;const lim=old.stackSize||64;for(let k=w.inventoryStart;k<w.slots.length&&left;k++){const t=w.slots[k];if(t&&t.name===old.name&&t.count<lim){const m=Math.min(lim-t.count,left);t.count+=m;left-=m;}}for(let k=w.inventoryStart;k<w.slots.length&&left;k++){if(!w.slots[k]){w.slots[k]={...old,count:left};left=0;}}w.slots[slot]=left?{...old,count:left}:null;if(inject){const fn=inject;inject=null;fn(w);}}return;}if(!cur){w.selectedItem=copy(old);w.slots[slot]=null;if(slot<w.inventoryStart&&inject){const fn=inject;inject=null;fn(w);}return;}
 if(!old){if(button===1){w.slots[slot]={...cur,count:1};cur.count--;if(!cur.count)w.selectedItem=null;}else{w.slots[slot]=copy(cur);w.selectedItem=null;}return;}
 if(old.name===cur.name){const n=Math.min(button===1?1:cur.count,old.stackSize-old.count);old.count+=n;cur.count-=n;if(!cur.count)w.selectedItem=null;return;}w.slots[slot]=cur;w.selectedItem=old;
};
const {runBatch}=require('../src/automation/batch-sort');const cancel=require('../src/host/cancellation');
const counts=(items,name)=>items.filter(i=>i?.name===name).reduce((n,i)=>n+i.count,0);
const clickMode=require('../src/config/click-mode');const MODE=process.env.CLICK_MODE||'modern';
// Tests of 1.8.1+ Drop-Off behaviour (modern mode only).
const mtest=(name,fn)=>test(name,{skip:MODE!=='modern'},fn);
beforeEach(()=>{clickMode.useMode(MODE);refuse=null;ground=null;rows.clear();snapshots.clear();registered=[{...source},{...dest}];roles={};clicks=[];serverSync=null;serverBefore=null;syncs=0;containers={1:[item('stone',64),item('bread',32),null],2:[null,null,null,null]};player=[null,null,null];opens=[];inject=null;swap=false;lose=false;closeCount=0;bot.currentWindow=null;bot.inventory.items=()=>player.map((i,s)=>i?{...i,slot:9+s}:null).filter(Boolean);bot.registry={foodsByName:{bread:{foodPoints:5,saturation:6},golden_apple:{foodPoints:4,saturation:9.6}}};cancel.end();});
test('one batch collects different stacks then opens a destination once; handles changed player slot positions',async()=>{swap=true;const result=await runBatch(bot,source);assert.equal(result.picked,96);assert.equal(result.moved,96);assert.deepEqual(opens,[1,2]);assert.equal(counts(containers[2],'stone'),64);assert.equal(counts(containers[2],'bread'),32);assert.ok(player.every(i=>!i));assert.equal(rows.size,0);});
test('concurrent addition to the dump does not invalidate a verified pickup',async()=>{inject=w=>{w.slots[2]=item('stone',12);};const result=await runBatch(bot,source);assert.equal(result.picked,108);assert.equal(result.moved,108);assert.equal(counts(containers[2],'stone'),76);assert.ok(containers[1].every(i=>!i));});
test('pre-existing identical food/stock remains in player inventory',async()=>{player=[item('bread',5),null,null];const result=await runBatch(bot,source);assert.equal(result.moved,96);/* whole stacks (1.14.1): the bot's own 5 bread merged with the cargo go in too */assert.equal(counts(player,'bread')+counts(containers[2],'bread'),37);assert.ok(counts(containers[2],'bread')>=32);assert.equal(rows.size,0);});
test('full storage returns cargo to original dump and clears verified hold',async()=>{containers[2]=Array.from({length:4},()=>item('dirt',64));const result=await runBatch(bot,source);assert.equal(result.returned,96);assert.equal(result.moved,0);assert.equal(counts(containers[1],'stone'),64);assert.equal(counts(containers[1],'bread'),32);assert.equal(rows.size,0);});
test('cancelling with cargo stops new pickups and leaves verified cargo in bot',async()=>{cancel.begin(99,'sort_dropoff');inject=()=>cancel.request(99);await assert.rejects(runBatch(bot,source),cancel.CancelledError);assert.equal(counts(player,'stone'),64);assert.deepEqual(opens,[1]);assert.equal(counts(containers[1],'bread'),32);assert.equal(rows.size,0);});
test('missing carried items leaves recovery hold instead of retrying',async()=>{lose=true;await assert.rejects(runBatch(bot,source),/Carried quantity mismatch/);assert.ok(rows.has('transfer_hold'));assert.equal(JSON.parse(rows.get('transfer_hold')).phase,'unknown');});
test('waits for new items during the idle collection window',async()=>{containers[1]=[null,null,null];let inserted=false;const result=await runBatch(bot,source,p=>{if(!inserted&&p.stage==='waiting for deposits'){inserted=true;bot.currentWindow.slots[0]=item('stone',5);}});assert.equal(result.moved,5);});

test('full 36-slot inventory immediately leaves Dump and unloads all cargo, with source items remaining',async()=>{
 containers[1]=Array.from({length:54},(_,i)=>item('item_'+i,64));containers[2]=Array(54).fill(null);player=Array(36).fill(null);const progress=[];
 const result=await runBatch(bot,source,p=>progress.push(p));
 assert.equal(result.picked,36*64);assert.equal(result.moved,36*64);assert.equal(result.remaining,18*64);assert.ok(player.every(i=>!i));assert.deepEqual(opens,[1,2]);assert.equal(rows.size,0);
 assert.ok(progress.some(p=>p.stage==='unloading batch: inventory full'&&p.carried===36*64));assert.ok(progress.some(p=>p.stage==='walking to Storage'&&p.target===dest.name));
});
test('full first Storage chest and reclassified second target do not stop batch',async()=>{
 registered.push({...dest2},chest(4,'storage'));roles[3]='food';containers[2]=Array(4).fill(item('dirt',64));containers[3]=Array(4).fill(null);containers[4]=Array(4).fill(null);
 const r=await runBatch(bot,source);assert.equal(r.moved,96);assert.deepEqual(opens,[1,2,3,4]);assert.ok(player.every(i=>!i));assert.ok(containers[3].every(i=>!i));assert.equal(rows.size,0);
});
test('partial exact stacks are filled using full clicks before free slots',async()=>{
 containers[1]=[item('stone',64),null,null];containers[2]=[item('stone',60),null,null,null];player=[item('stone',60),null,null];
 const r=await runBatch(bot,source);assert.equal(r.moved,64);assert.equal(counts(player,'stone'),60);assert.equal(counts(containers[2],'stone'),124);assert.ok(clicks.length<25,`too many clicks: ${clicks.length}`);
});
test('already full inventory triggers cleanup even when encountered during a Dump batch',async()=>{
 player=Array.from({length:3},()=>item('personal',64));const r=await runBatch(bot,source);assert.equal(r.recoveredInventory,true);assert.deepEqual(opens,[1,2]);assert.equal(rows.size,0);assert.equal(counts(player,'personal'),0);assert.equal(counts(containers[2],'personal'),192);
});

const {sortOwnInventory,inventoryPlan}=require('../src/automation/self-sort');
test('self-sort empties 36 preexisting inventory slots without visiting any Dump chest',async()=>{
 player=Array.from({length:36},(_,i)=>item('cargo_'+i,64));containers[2]=Array(54).fill(null);const progress=[];const r=await sortOwnInventory(bot,p=>progress.push(p));assert.equal(r.moved,2304);assert.equal(r.remaining,0);assert.deepEqual(opens,[2]);assert.ok(player.every(i=>!i));assert.equal(rows.size,0);assert.ok(progress.some(p=>p.phase==='self_sort'&&p.done===2304));
});
test('self-sort preserves 16 allowed food, stores golden apples and surplus food',async()=>{
 player=[item('bread',32),item('golden_apple',5),item('diamond_sword',1)];assert.equal(inventoryPlan(bot).reduce((n,i)=>n+i.count,0),22);const r=await sortOwnInventory(bot);assert.equal(r.moved,22);/* one stack of 32: it goes in whole instead of 16 one-by-one clicks */assert.equal(counts(player,'bread'),0);assert.equal(counts(containers[2],'bread'),32);assert.equal(counts(containers[2],'golden_apple'),5);assert.equal(counts(containers[2],'diamond_sword'),1);assert.equal(rows.size,0);
});
test('self-sort tries another chest, leaves verified residual if all storage full',async()=>{
 player=[item('stone',64),item('bread',16),item('diamond',64)];containers[2]=[item('stone',32)];registered.push({...dest2});containers[3]=[item('diamond',32)];const r=await sortOwnInventory(bot);assert.equal(r.moved,64);assert.equal(r.remaining,64);assert.deepEqual(opens,[2,3]);assert.equal(counts(player,'stone'),32);assert.equal(counts(player,'diamond'),32);assert.equal(rows.size,0);
});
test('self-sort does not bypass an unresolved transfer safety hold',async()=>{player=[item('stone',64),null,null];rows.set('transfer_hold',JSON.stringify({phase:'unknown'}));await assert.rejects(sortOwnInventory(bot),/Transfer recovery required/);assert.deepEqual(opens,[]);assert.equal(counts(player,'stone'),64);});
test('self-sort cancellation leaves remaining inventory safely in the bot',async()=>{player=[item('stone',64),item('diamond',64),null];cancel.begin(123);await assert.rejects(sortOwnInventory(bot,p=>{if(p.done===64)cancel.request(123);}),cancel.CancelledError);assert.equal(counts(containers[2],'stone'),64);assert.equal(counts(player,'diamond'),64);assert.equal(rows.size,0);});


test('server-rejected pickup rolls back local prediction and retries only unchanged state',async()=>{
 let rejected=false;serverSync=async w=>{if(!rejected){rejected=true;w.slots=serverBefore.slots.map(copy);w.selectedItem=copy(serverBefore.cursor);}};
 const r=await runBatch(bot,source);assert.equal(r.moved,96);assert.equal(syncs,clicks.length);assert.ok(rejected);assert.ok(containers[1].every(i=>!i));assert.equal(rows.size,0);
});
test('persistently ignored pickup never counts ghost cargo or moves to storage',async()=>{
 serverSync=async w=>{w.slots=serverBefore.slots.map(copy);w.selectedItem=copy(serverBefore.cursor);};
 const r=await runBatch(bot,source);assert.equal(r.ignored,true);assert.equal(r.picked,0);assert.equal(clicks.length,10);assert.ok(syncs>=clicks.length);assert.deepEqual(opens,[1]);assert.equal(counts(containers[1],'stone'),64);assert.ok(player.every(i=>!i));assert.equal(rows.get('transfer_hold'),undefined);
});
test('missing server snapshot times out with no further clicks or predicted cargo commits',async()=>{
 serverSync=()=>new Promise(()=>{});await assert.rejects(runBatch(bot,source),/synchronization timed out/);assert.equal(clicks.length,1);assert.equal(closeCount,0);assert.equal(JSON.parse(rows.get('transfer_hold')).phase,'unknown');
});
test('ignored Storage deposit cannot be recorded as a successful move',async()=>{
 serverSync=async w=>{if(opens.at(-1)===2){w.slots=serverBefore.slots.map(copy);w.selectedItem=copy(serverBefore.cursor);}};
 await assert.rejects(runBatch(bot,source),/Server ignored \d+ clicks/);assert.equal(counts(containers[2],'stone'),0);const j=JSON.parse(rows.get('transfer_hold'));assert.equal(j.phase,'unknown');assert.equal(j.confirmedMoved,0);
});

const recovery=require('../src/automation/sort-recovery');
test('legacy sort hold checks actual carried stock and both affected chests before clearing',async()=>{
 const {fp}=require('../src/storage/transfer');const f=fp(item('stone',64));containers[1]=[item('stone',40),null,null];player=[item('stone',24),null,null];
 rows.set('transfer_hold',JSON.stringify({kind:'sort_batch',phase:'unknown',source:1,destination:2,operation:'pickup',fingerprint:f,amount:64,cargo:[{fingerprint:f,count:0,baseline:0}]}));
 const r=await recovery.recoverAndUnload(bot);assert.equal(r.checked,2);assert.equal(r.moved,24);assert.equal(counts(containers[2],'stone'),24);assert.equal(rows.size,0);
});
test('recovery retains hold if expected cargo cannot be located',async()=>{
 const {fp}=require('../src/storage/transfer');const f=fp(item('stone',64));containers[1]=[null,null,null];
 rows.set('transfer_hold',JSON.stringify({kind:'sort_batch',source:1,destination:2,cargo:[{fingerprint:f,count:64,baseline:0}]}));
 await assert.rejects(recovery.reconcile(bot),/could not locate/);assert.ok(rows.has('transfer_hold'));assert.equal(recovery.canAutoRecover(),false);
});
test('recovery refuses an unacknowledged timed-out click without further clicks',async()=>{
 serverSync=()=>new Promise(()=>{});await assert.rejects(runBatch(bot,source),/synchronization timed out/);const n=clicks.length;
 await assert.rejects(recovery.reconcile(bot),/no confirmed response/);assert.equal(clicks.length,n);assert.ok(rows.has('transfer_hold'));
});
test('unknown custom cursor triggers fresh login and affected chest reconciliation without blind clicks',async()=>{
 const {fp}=require('../src/storage/transfer');const f=fp(item('stone',64));
 const connection=require('../src/host/connection');const oldGet=connection.getBot;let current=bot, resets=0;
 // Reproduce a slot-change error with a custom cursor that does not match the
 // expected stone. A simulated server returns both items on disconnect.
 containers[1]=[item('stone',64),null,null];
 const {withWindow}=require('../src/storage/transfer');
 await withWindow(bot,source,async w=>{w.selectedItem={...item('stone',1),nbt:{plugin:'custom'}};});
 rows.set('transfer_hold',JSON.stringify({kind:'sort_batch',source:1,destination:2,operation:'pickup',fingerprint:f,amount:64,cargo:[{fingerprint:f,count:0,baseline:0}]}));
 const replacement=Object.create(bot);Object.defineProperty(replacement,'currentWindow',{get:()=>bot.currentWindow,set:w=>{bot.currentWindow=w;}});
 connection.getBot=()=>current;connection.getState=()=>({status:current?'online':'offline',enabled:true});
 connection.resetSession=()=>{resets++;const w=bot.currentWindow;containers[1]=w.slots.slice(0,w.inventoryStart).map(copy);containers[1][1]=copy(w.selectedItem);bot.currentWindow=null;current=replacement;};
 try{const result=await recovery.reconcile(bot);assert.equal(result.checked,2);assert.equal(resets,1);assert.equal(clicks.length,0);assert.equal(rows.size,0);assert.equal(containers[1][1].nbt.plugin,'custom');}
 finally{connection.getBot=oldGet;delete connection.getState;delete connection.resetSession;}
});
test('cancelling while waiting for recovery reconnect retains hold',async()=>{
 const connection={getBot:()=>null,getState:()=>({status:'offline',enabled:true})};cancel.begin(105,'recover_sort');
 rows.set('transfer_hold',JSON.stringify({kind:'sort_batch'}));const pending=recovery.waitForFreshSession(connection,bot);const rejection=assert.rejects(pending,cancel.CancelledError);cancel.request(105);await rejection;assert.ok(rows.has('transfer_hold'));
});

test('delivery of 500 items batches eight stacks in one pickup and deposit trip',async()=>{
 const delivery=chest(3,'bringto');registered.push(delivery);containers[2]=Array.from({length:8},()=>item('stone',64));containers[3]=Array(54).fill(null);player=Array(36).fill(null);
 const {transfer,fp}=require('../src/storage/transfer');const progress=[];
 const n=await transfer(bot,dest,delivery,fp(item('stone',1)),500,p=>progress.push(p));
 assert.equal(n,500);assert.equal(counts(containers[2],'stone'),12);assert.equal(counts(containers[3],'stone'),500);assert.ok(player.every(i=>!i));assert.deepEqual(opens,[2,3,2,3]);assert.ok(progress.some(p=>p.carried===500));assert.equal(rows.size,0);
});
test('delivery of three non-stackable items preserves exact quantity',async()=>{
 const delivery=chest(3,'bringto');registered.push(delivery);const sword=()=>({...item('sword',1),stackSize:1});containers[2]=[sword(),sword(),sword(),sword()];containers[3]=Array(9).fill(null);player=Array(4).fill(null);
 const {transfer,fp}=require('../src/storage/transfer');assert.equal(await transfer(bot,dest,delivery,fp(sword()),3),3);assert.equal(counts(containers[2],'sword'),1);assert.equal(counts(containers[3],'sword'),3);assert.equal(rows.size,0);
});
test('destination full on preflight does not withdraw any cargo or create a hold',async()=>{
 const delivery=chest(3,'bringto');registered.push(delivery);containers[2]=[item('stone',64)];containers[3]=[item('dirt',64)];const {transfer,fp}=require('../src/storage/transfer');
 await assert.rejects(transfer(bot,dest,delivery,fp(item('stone',1)),20),/no compatible free space/);assert.equal(clicks.length,0);assert.equal(rows.size,0);assert.equal(counts(containers[2],'stone'),64);
});
test('server rejects a delivery click; durable hold prevents duplicate delivery',async()=>{
 const delivery=chest(3,'bringto');registered.push(delivery);containers[2]=[item('stone',64)];containers[3]=Array(3).fill(null);const {transfer,fp}=require('../src/storage/transfer');
 serverSync=async w=>{if(opens.at(-1)===3){w.slots=serverBefore.slots.map(copy);w.selectedItem=copy(serverBefore.cursor);}};
 await assert.rejects(transfer(bot,dest,delivery,fp(item('stone',1)),64),/verification failed|Server ignored/);assert.equal(JSON.parse(rows.get('transfer_hold')).kind,'delivery_batch');assert.equal(counts(containers[3],'stone'),0);
});

test('Dump slot refilled during pickup: verified cursor permits continued sorting',async()=>{inject=w=>{w.slots[0]=item('diamond',12);};const r=await runBatch(bot,source);assert.equal(r.moved,108);assert.equal(counts(containers[2],'diamond'),12);assert.equal(rows.size,0);});
mtest('live Dump slot changed before first click replans without unsafe pickup',async()=>{const cfg=require('../src/config/settings');cfg.transferClickDelayMs=15;try{let changed=false;const reg=require('../src/storage/chest-registry');const original=reg.recordDetectedName;reg.recordDetectedName=(id,...args)=>{if(id===1&&!changed){changed=true;setTimeout(()=>{if(bot.currentWindow)bot.currentWindow.slots[0]=item('stone',32);},5);}return original(id,...args);};try{const r=await runBatch(bot,source);assert.equal(r.moved,128);assert.equal(counts(containers[2],'stone'),96);assert.equal(rows.size,0);}finally{reg.recordDetectedName=original;}}finally{cfg.transferClickDelayMs=0;}});
test('tidy batch takes only the chosen types from a Storage chest and can return them there',async()=>{
 registered[0].role='storage';const src={...source,role:'storage'};
 const r=await runBatch(bot,src,()=>{},{pick:i=>i.name==='stone',sourceRole:'storage',waitMs:0});
 assert.equal(r.moved,64);assert.equal(counts(containers[1],'bread'),32);assert.equal(counts(containers[2],'stone'),64);assert.deepEqual(opens,[1,2]);
 containers[1]=[item('stone',64),null,null];containers[2]=Array(4).fill(item('dirt',64));opens=[];
 const back=await runBatch(bot,src,()=>{},{pick:i=>i.name==='stone',sourceRole:'storage',waitMs:0});
 assert.equal(back.returned,64);assert.equal(counts(containers[1],'stone'),64);assert.equal(rows.size,0);
});
test('sorting existing chests swaps misplaced items out of a full chest to make room',async()=>{
 registered=[chest(1,'storage'),chest(2,'storage')];
 containers[1]=[item('stone',64),item('bread',64),null];containers[2]=[item('stone',64),item('apple',64)];
 const layout=new Map([[1,new Map([['Stone & building',null]])],[2,new Map([['Food',null]])]]);
 const load=()=>({chests:registered.map(c=>({...c,last_scanned_at:'t',slot_count:containers[c.id].length})),
  rows:registered.flatMap(c=>containers[c.id].map((i,slot)=>i&&{chest_id:c.id,slot,fingerprint:'fp-'+i.name,item_name:i.name,count:i.count,item_json:'{}'}).filter(Boolean)),homes:new Map(),layout});
 const {category}=require('../src/storage/categories');
 const r=await runBatch(bot,registered[0],()=>{},{pick:i=>i.name==='bread',sourceRole:'storage',waitMs:0,load,
  consolidateFrom:{accepts:(e,d)=>d.owns.has(category(e.name)),allowEmpty:()=>false,swap:true},
  swap:(id,i)=>!layout.get(id).has(category(i.name))});
 assert.equal(counts(containers[2],'bread'),64);assert.equal(counts(containers[2],'stone'),0);
 assert.equal(counts(containers[1],'stone'),128);assert.equal(counts(containers[1],'bread'),0);
 assert.ok(player.every(i=>!i));assert.equal(rows.size,0);
});
test('random pickups of dropped items during many sorting runs never stop the sort or lose items',async()=>{
 for(let seed=1;seed<=40;seed++){
  let x=seed*7919;const rnd=()=>(x=(x*16807)%2147483647)/2147483647;
  rows.clear();opens=[];registered=[chest(1,'dropoff'),chest(2,'storage'),chest(3,'storage')];roles={};
  const names=['stone','bread','dirt','oak_log'];
  containers={1:Array.from({length:6},()=>rnd()<0.7?item(names[Math.floor(rnd()*4)],1+Math.floor(rnd()*64)):null),2:Array(9).fill(null),3:Array(9).fill(null)};
  player=Array(6).fill(null);bot.currentWindow=null;
  const total=n=>[...Object.values(containers).flat(),...player].filter(i=>i?.name===n).reduce((a,i)=>a+i.count,0);
  const before=Object.fromEntries([...names,'stick'].map(n=>[n,total(n)]));
  ground={chance:0.2,rnd,added:new Map()};
  try{await runBatch(bot,registered[0]);}catch(e){assert.fail(`seed ${seed}: ${e.message}`);}
  const added=ground.added;ground=null;
  for(const n of [...names,'stick'])assert.equal(total(n),before[n]+(added.get(n)||0),`seed ${seed}: ${n} not conserved`);
  assert.equal(rows.size,0,`seed ${seed}: hold left behind`);
 }
});
test('random pickups while the bot empties its own inventory never stop it or lose items',async()=>{
 for(let seed=1;seed<=30;seed++){
  let x=seed*104729;const rnd=()=>(x=(x*16807)%2147483647)/2147483647;
  rows.clear();opens=[];registered=[chest(2,'storage'),chest(3,'storage')];roles={};bot.currentWindow=null;
  containers={2:Array(9).fill(null),3:Array(9).fill(null)};
  const names=['stone','dirt','oak_log'];
  player=Array.from({length:6},()=>rnd()<0.6?item(names[Math.floor(rnd()*3)],1+Math.floor(rnd()*64)):null);
  const total=n=>[...Object.values(containers).flat(),...player].filter(i=>i?.name===n).reduce((a,i)=>a+i.count,0);
  const before=Object.fromEntries([...names,'stick','bread'].map(n=>[n,total(n)]));
  ground={chance:0.2,rnd,added:new Map()};
  try{await sortOwnInventory(bot);}catch(e){assert.fail(`seed ${seed}: ${e.message}`);}
  const added=ground.added;ground=null;
  for(const n of Object.keys(before))assert.equal(total(n),before[n]+(added.get(n)||0),`seed ${seed}: ${n} not conserved`);
  assert.equal(rows.size,0,`seed ${seed}: hold left behind`);
 }
});
test('recovery tolerates the bot picking up dropped items between chest checks',async()=>{
 const {fp}=require('../src/storage/transfer');const f=fp(item('stone',64));containers[1]=[item('stone',40),null,null];player=[item('stone',24),null,null];
 rows.set('transfer_hold',JSON.stringify({kind:'sort_batch',phase:'unknown',source:1,destination:2,operation:'pickup',fingerprint:f,amount:64,cargo:[{fingerprint:f,count:0,baseline:0}]}));
 let calls=0;serverSync=w=>{if(++calls===2){const i=w.slots.findIndex((s,k)=>k>=w.inventoryStart&&!s);w.slots[i]=item('stick',3);}};
 const r=await recovery.recoverAndUnload(bot);assert.equal(r.checked,2);assert.equal(rows.size,0);
 serverSync=null;
});
test('a bot-inventory item that disappears before a visit (potion thrown or used) is left out instead of stopping the sort',async()=>{
 const {sortOwnInventory}=require('../src/automation/self-sort');
 player=[item('splash_potion',1),item('stone',10),null];lose=true; // the harness removes player slot 0 when chest 2 opens
 const r=await sortOwnInventory(bot);assert.equal(r.moved,10);assert.equal(r.remaining,0);assert.equal(counts(containers[2],'stone'),10);assert.equal(rows.get('transfer_hold'),undefined);
});
mtest('with every slot used, the bot still tops up part-filled stacks before leaving the dump',async()=>{
 player=[item('stone',10),item('dirt',64),item('dirt',64)];containers[1]=[item('stone',40),item('bread',32),null];
 const r=await runBatch(bot,source);
 assert.equal(counts(containers[1],'stone'),0,'stone topped up into the part-filled stack');
 assert.ok(r.picked>=40);
});
test('with every slot used, the bot does not grab a dump stack it can only partly take and put the rest back',async()=>{
 player=[item('stone',63),item('dirt',64),item('dirt',64)];containers[1]=[item('stone',64),null,null];
 const r=await runBatch(bot,source);
 assert.equal(counts(containers[1],'stone'),64);assert.equal(clicks.filter(c=>c[0]===3&&c[1]===0).length,0,'no pickup click on the dump stack');
});
mtest('dump stacks are taken with a shift-click, never via the cursor',async()=>{
 const r=await runBatch(bot,source);assert.equal(r.moved,96);assert.equal(rows.size,0);
});
mtest('shift-click: items leave the dump but never arrive: stop after one click, nothing retried',async()=>{
 serverSync=async w=>{if(opens.at(-1)===1)for(let k=w.inventoryStart;k<w.slots.length;k++)if(w.slots[k]?.name==='stone')w.slots[k]=null;};
 await assert.rejects(runBatch(bot,source),/did not reach the bot's inventory/);assert.equal(clicks.length,1);
});
mtest('a different item showing up on the cursor after a shift-click is put into the bot, sorting goes on',async()=>{
 let once=true;serverSync=async w=>{if(once&&opens.at(-1)===1&&!w.selectedItem){once=false;w.selectedItem=item('dirt',1);}};
 const r=await runBatch(bot,source);assert.equal(r.moved,96);assert.equal(rows.size,0);assert.equal(counts(player,'dirt'),1);
});
mtest('an item left on the cursor from an earlier click is put away when the dump opens, then sorting goes on',async()=>{
 cursorOnOpen=item('baked_potato',5);
 const r=await runBatch(bot,source);assert.equal(r.moved,96);assert.equal(rows.size,0);
 assert.equal(counts(player,'baked_potato')+counts(containers[1],'baked_potato')+counts(containers[2],'baked_potato'),5,'the potatoes are kept, not lost');
});
mtest('a shift-click that leaves the same item on the cursor: it is put away and counted',async()=>{
 let once=true;serverSync=async w=>{if(once&&opens.at(-1)===1){const s=w.slots.findIndex((x,i)=>i>=w.inventoryStart&&x?.name==='stone');if(s>=0){once=false;w.selectedItem=w.slots[s];w.slots[s]=null;}}};
 const r=await runBatch(bot,source);assert.equal(r.moved,96);assert.equal(rows.size,0);
});
mtest('a phantom cursor item that no click can place is detected and the sort carries on',async()=>{
 cursorOnOpen={...item('baked_potato',14),phantom:true};
 const real=bot.clickWindow;let ignored=0;
 bot.clickWindow=async function(slot,button,mode){if(this.currentWindow?.selectedItem?.phantom){clicks.push([this.currentWindow.inventoryStart,slot,button]);ignored++;return;}return real.call(this,slot,button,mode);};
 try{const result=await runBatch(bot,source);assert.equal(result.moved,96);assert.ok(ignored>=2);assert.equal(counts(player,'baked_potato'),0);assert.equal(rows.size,0);}
 finally{bot.clickWindow=real;}
});
mtest('a deposit click the server handles differently (stack lands in another slot) is replanned, not held',async()=>{
 let once=true;serverSync=async w=>{if(once&&opens.at(-1)===2&&!w.selectedItem){const s=w.slots.findIndex((x,i)=>i<w.inventoryStart&&x);const e=w.slots.findIndex((x,i)=>i<w.inventoryStart&&i>s&&!x);if(s>=0&&e>=0){once=false;w.slots[e]=w.slots[s];w.slots[s]=null;}}};
 const result=await runBatch(bot,source);assert.equal(once,false);assert.equal(result.moved,96);assert.equal(counts(containers[2],'stone'),64);assert.equal(counts(containers[2],'bread'),32);assert.ok(player.every(i=>!i));assert.equal(rows.size,0);
});
test('a click that loses items still stops with a hold',async()=>{
 let once=true;serverSync=async w=>{if(once&&opens.at(-1)===2&&!w.selectedItem){const s=w.slots.findIndex((x,i)=>i<w.inventoryStart&&x);if(s>=0){once=false;w.slots[s]=null;}}};
 await assert.rejects(runBatch(bot,source),/missing/);assert.ok(rows.has('transfer_hold'));
});
mtest('a shift-click that leaves a stack stuck on the cursor: the chest is closed and reopened and the stack counts as picked up',async()=>{
 const real=bot.clickWindow;let stuck=0,held=null;
 // The server's cursor survives the bot clearing its own copy, until the chest closes.
 let opensAt=0;serverSync=async w=>{if(held&&opens.length>opensAt)held=null;if(held)w.selectedItem=held;};
 bot.clickWindow=async function(slot,button,mode){const w=this.currentWindow;
  // This server puts the first shifted stack on the cursor and then ignores every click while it is there.
  if(mode===1&&!stuck&&w.slots[slot]&&slot<w.inventoryStart){stuck++;opensAt=opens.length;clicks.push([w.inventoryStart,slot,button]);held=w.selectedItem=w.slots[slot];w.slots[slot]=null;return;}
  if(w.selectedItem&&held){clicks.push([w.inventoryStart,slot,button]);return;}
  return real.call(this,slot,button,mode);};
 try{const result=await runBatch(bot,source);assert.equal(stuck,1);assert.equal(result.picked,96);assert.equal(result.moved,96);assert.equal(counts(containers[2],'stone'),64);assert.equal(counts(containers[2],'bread'),32);assert.ok(player.every(i=>!i));assert.equal(rows.size,0);}
 finally{bot.clickWindow=real;}
});
test('clicks on 1.21.5+ send an empty hashed stack as absent, like the vanilla client',()=>{
 const {fixClickPacket}=require('../src/storage/transfer');
 const modern={registry:{version:{'>=':v=>true}}},old={registry:{version:{'>=':v=>false}}};
 const p={windowId:6,stateId:5,slot:2,mouseButton:0,mode:1,changedSlots:[{location:2,item:{itemCount:0,components:[],removeComponents:[]}},{location:60,item:{itemId:5,itemCount:14,components:[],removeComponents:[]}}],cursorItem:{itemCount:0,components:[],removeComponents:[]}};
 const f=fixClickPacket(modern,p);assert.equal(f.cursorItem,undefined);assert.equal(f.changedSlots[0].item,undefined);assert.equal(f.changedSlots[1].item.itemCount,14);
 assert.deepEqual(fixClickPacket(old,p),p);
});
mtest('a cursor item the server keeps reporting but that is not there (closing returns nothing) is ignored and the sort completes',async()=>{
 const ghost=()=>({...item('cooked_beef',14),ghost:true});
 const real=bot.clickWindow,inv=bot.inventory;let ignored=0;
 bot.inventory={...inv,slots:Array(46).fill(null),inventoryStart:9,inventoryEnd:45};
 cursorOnOpen=ghost();serverSync=async w=>{if(!w.selectedItem)w.selectedItem=ghost();};
 bot.clickWindow=async function(slot,button,mode){const w=this.currentWindow;if(w.selectedItem?.ghost){ignored++;clicks.push([w.inventoryStart,slot,button]);return;}return real.call(this,slot,button,mode);};
 try{const result=await runBatch(bot,source);assert.ok(ignored>=2);assert.equal(result.moved,96);assert.equal(counts(containers[2],'stone'),64);assert.equal(counts(containers[2],'bread'),32);assert.equal(counts(player,'cooked_beef'),0);assert.equal(rows.size,0);
  assert.ok(require('../src/storage/transfer').isGhost(bot,item('cooked_beef',14)));}
 finally{bot.clickWindow=real;bot.inventory=inv;}
});

test('classic mode: dump stacks are taken with normal clicks and collection ends at the first full inventory',{skip:MODE!=='modern'},async()=>{
 clickMode.useMode('classic');
 try{const result=await runBatch(bot,source);assert.equal(result.moved,96);assert.ok(clicks.length>0);
  assert.equal(counts(containers[2],'stone'),64);assert.equal(counts(containers[2],'bread'),32);assert.equal(rows.size,0);}
 finally{clickMode.useMode(MODE);}
});
test('self-sort keeps the food stack in the bot\'s hand and deposits from other slots first',async()=>{
 const inv=bot.inventory,q=bot.quickBarSlot;
 player=Array(36).fill(null);player[0]=item('bread',10);player[27]=item('bread',20);player[5]=item('stone',64);
 containers[2]=Array(54).fill(null);bot.quickBarSlot=0;
 bot.inventory={...inv,get slots(){const s=Array(46).fill(null);player.forEach((x,i)=>{s[9+i]=x;});return s;}};
 try{const plan=inventoryPlan(bot);assert.equal(plan.find(e=>e.name==='bread')?.count||0,10);
  const r=await sortOwnInventory(bot);assert.equal(r.moved,74);assert.equal(player[27]?.name,'bread');assert.equal(player[27].count,20);assert.equal(counts(containers[2],'bread'),10);}
 finally{bot.inventory=inv;bot.quickBarSlot=q;}
});
test('deposits never split a stack item by item, and the hand food stack never goes in',async()=>{
 const inv=bot.inventory,q=bot.quickBarSlot;
 player=Array(36).fill(null);player[0]=item('cod',20);player[27]=item('cod',10);player[3]=item('salmon',7);
 containers[2]=Array(54).fill(null);bot.quickBarSlot=0;bot.registry.foodsByName.cod={foodPoints:2,saturation:0.4};bot.registry.foodsByName.salmon={foodPoints:2,saturation:0.4};
 bot.inventory={...inv,get slots(){const s=Array(46).fill(null);player.forEach((x,i)=>{s[9+i]=x;});return s;}};
 try{const r=await sortOwnInventory(bot);
  assert.equal(player[27]?.name,'cod');assert.equal(player[27].count,10);   // hand stack untouched
  assert.equal(counts(containers[2],'cod'),20);assert.equal(counts(containers[2],'salmon'),7);
  assert.ok(clicks.every(c=>c[2]===0),'no right-click (one item) placements');}
 finally{bot.inventory=inv;bot.quickBarSlot=q;}
});

test('fast mode: dump stacks and deposits go by batched shift-clicks with one server check each',async()=>{
 const speed=require('../src/config/speed');speed.useMode('fast');
 try{const before=syncs;const result=await runBatch(bot,source);
  assert.equal(result.picked,96);assert.equal(result.moved,96);assert.equal(counts(containers[2],'stone'),64);assert.equal(counts(containers[2],'bread'),32);assert.ok(player.every(i=>!i));assert.equal(rows.size,0);
  if(process.env.DBG)console.log("SYNCS",syncs-before,clicks.length);assert.ok(syncs-before<=6,`server checks: ${syncs-before}`);}
 finally{speed.useMode(null);}
});
// storage 1.27.0 (TorikNet: "Recovery could not locate all expected items", after the crafting bot
// had taken from a chest the storage bot was filling).
test('recovery closes a transfer when another bot took from the same chests during it',async()=>{
 const others=require('../src/storage/others');others._list.length=0;
 const {fp}=require('../src/storage/transfer');const f=fp(item('stone',64));containers[1]=[null,null,null];
 rows.set('transfer_hold',JSON.stringify({kind:'sort_batch',source:1,destination:2,cargo:[{fingerprint:f,count:64,baseline:0}],startedAt:Date.now()-1000}));
 others.note(2,'Crafting');   // what the shared storage API records when another plugin reports a take
 try{const r=await recovery.reconcile(bot);assert.equal(r.checked,2);assert.equal(rows.size,0,'the transfer is closed');}
 finally{others._list.length=0;}
});
test('a take from before the transfer started explains nothing',async()=>{
 const others=require('../src/storage/others');others._list.length=0;
 const {fp}=require('../src/storage/transfer');const f=fp(item('stone',64));containers[1]=[null,null,null];
 others.note(2,'Crafting');await new Promise(r=>setTimeout(r,5));
 rows.set('transfer_hold',JSON.stringify({kind:'sort_batch',source:1,destination:2,cargo:[{fingerprint:f,count:64,baseline:0}],startedAt:Date.now()}));
 try{await assert.rejects(recovery.reconcile(bot),/could not locate/);assert.ok(rows.has('transfer_hold'));}
 finally{others._list.length=0;}
});
// storage 1.27.0 (TorikNet: "couldn't reach dumpchest"): the other storage bot's packing box boxed
// the bot in, and it gave up on every chest one after another.
test("a bot boxed in by another storage bot's packing box waits for it instead of giving up",async()=>{
 const su=require('../src/automation/shulker-unpack'),orig=su.otherBoxesNear;let box=true,refused=0;
 su.otherBoxesNear=()=>box?[{x:1,y:64,z:0,name:'shulker_box'}]:[];
 refuse=c=>{if(c.id!==2||!box)return null;refused++;setTimeout(()=>{box=false;},300);return Error('Pathfinder ended outside goal');};
 try{
  const r=await runBatch(bot,source);
  assert.ok(refused>=1);assert.equal(r.moved,96);assert.deepEqual(r.unreachable,[]);
  assert.equal(counts(containers[2],'stone'),64);assert.equal(counts(containers[2],'bread'),32);assert.equal(rows.size,0);
 }finally{su.otherBoxesNear=orig;}
});
test('a chest the bot cannot get to with no box in the way is still given up on',async()=>{
 const su=require('../src/automation/shulker-unpack'),orig=su.otherBoxesNear;su.otherBoxesNear=()=>[];
 refuse=c=>c.id===2?Error('Pathfinder ended outside goal'):null;
 try{const r=await runBatch(bot,source);assert.equal(r.moved,0);assert.equal(r.returned,96);assert.deepEqual(r.unreachable,[2]);}
 finally{su.otherBoxesNear=orig;}
});test('no safe hand at any chest ends the batch after 3 chests with the cargo and its hold kept (1.28.2)',async()=>{
 registered=[{...source},...Array.from({length:12},(_,i)=>chest(i+2,'storage'))];for(let i=2;i<14;i++)containers[i]=[null,null,null,null];
 let tried=0;refuse=c=>{if(c.role!=='storage')return null;tried++;return Object.assign(Error('No safe hotbar slot'),{code:'NO_SAFE_HAND'});};
 await assert.rejects(runBatch(bot,source),/No safe hotbar slot/);
 assert.equal(tried,3);assert.equal(counts(player,'stone'),64);assert.equal(counts(player,'bread'),32);assert.ok(rows.has('transfer_hold'));
});
test('one chest without a safe hand does not end the batch (1.28.2)',async()=>{
 registered.push({...dest2});containers[3]=[null,null,null,null];let n=0;
 refuse=c=>c.role==='storage'&&!n++?Object.assign(Error('No safe hotbar slot'),{code:'NO_SAFE_HAND'}):null;
 const r=await runBatch(bot,source);assert.equal(r.moved,96);assert.equal(rows.size,0);
});
test('food swapped into the hand during a batch stays there and the counts still add up (1.28.2)',async()=>{
 player=Array(36).fill(null);bot.quickBarSlot=0;let swapped=false;
 refuse=c=>{if(c.role==='storage'&&!swapped){swapped=true;const b=player.findIndex(i=>i?.name==='bread');[player[27],player[b]]=[player[b],player[27]];}return null;};
 try{const r=await runBatch(bot,source);assert.ok(swapped);assert.equal(counts(containers[2],'stone'),64);assert.equal(player[27]?.name,'bread');assert.equal(counts(player,'bread')+counts(containers[2],'bread'),32);assert.equal(r.returned,0);assert.equal(rows.size,0);}
 finally{delete bot.quickBarSlot;}
});
test('Fast mode without food never fills all 36 slots, so the next chest can be opened (1.28.3)',{skip:MODE!=='modern'},async()=>{
 // Real picking order: a shift-click fills the hotbar from its last slot first, the empty hand slot included.
 const speed=require('../src/config/speed');speed.useMode('fast');const inner=bot.clickWindow;
 bot.clickWindow=async function(slot,button,mode){const w=this.currentWindow,i=w.slots[slot];
  if(mode===1&&i&&slot<w.inventoryStart){for(let k=w.slots.length-1;k>=w.inventoryStart;k--)if(!w.slots[k]){w.slots[k]=i;w.slots[slot]=null;return;}return;}
  return inner.call(this,slot,button,mode);};
 containers[1]=Array.from({length:54},(_,i)=>item('item_'+i,64));containers[2]=Array(54).fill(null);player=Array(36).fill(null);bot.quickBarSlot=0;
 let empties=null;refuse=c=>{if(c.role==='storage'&&empties===null)empties=player.filter(i=>!i).length;return null;};
 try{const r=await runBatch(bot,source);assert.equal(empties,1);assert.equal(r.picked,35*64);assert.equal(r.moved,35*64);assert.equal(r.remaining,19*64);assert.equal(rows.size,0);}
 finally{bot.clickWindow=inner;delete bot.quickBarSlot;speed.useMode(null);}
});
// 1.29.22, live 2026-12-31: "expected slot/cursor counts 0/56, received 0/64": farmers unload into the stack
// the bot is just taking. That ended the whole sort.
const classically=async(change,then)=>{
 clickMode.useMode('classic');const cfg=require('../src/config/settings'),was=cfg.transferClickDelayMs,click=bot.clickWindow;cfg.transferClickDelayMs=15;let first=true;
 bot.clickWindow=async function(...a){const now=first;first=false;if(now)change?.(this.currentWindow);const r=await click.apply(this,a);if(now)then?.(this.currentWindow);return r;};
 try{return await runBatch(bot,source);}finally{bot.clickWindow=click;cfg.transferClickDelayMs=was;}
};
test('a Drop-Off stack that is topped up right at the click is taken, and nothing is lost or left',async()=>{
 containers[1]=[item('stone',56),null,null];const r=await classically(w=>{w.slots[0]=item('stone',64);});
 assert.equal(r.moved,64);assert.equal(counts(containers[2],'stone'),64);assert.equal(counts(player,'stone')+counts(containers[1],'stone'),0);assert.equal(rows.size,0);
});
test('another item than planned on the cursor is still not taken for a pickup',async()=>{
 containers[1]=[item('stone',56),null,null];await assert.rejects(classically(w=>{w.slots[0]=item('dirt',64);}),/verification failed|missing/);assert.ok(rows.has('transfer_hold'));
});
test('a picked-up stack the server moves into the bot by itself is counted, and the sort goes on',async()=>{
 containers[1]=[item('stone',56),item('bread',10),null];
 const r=await classically(null,()=>{serverSync=async w=>{serverSync=null;setTimeout(()=>{w.slots[w.inventoryStart+1]=w.selectedItem;w.selectedItem=null;},5);};});
 assert.equal(counts(containers[2],'stone'),56);assert.equal(counts(containers[2],'bread'),10);assert.equal(r.moved,66);assert.equal(rows.size,0);
});
