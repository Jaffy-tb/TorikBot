// The made-up world below is lower than the default storage floor: allow it (1.27.0).
process.env.STORAGE_MIN_Y='-64';
require('./helpers/host');const {test,beforeEach}=require('node:test');const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
// Settings store
const store=new Map();
stub('../src/host/database',{prepare(sql){return {get:k=>/transfer_hold/.test(sql)?undefined:(store.has(k)?{value:store.get(k)}:undefined),run:(k,v)=>{if(/DELETE/.test(sql))store.delete(k);else store.set(k,v);},all:(a,like)=>[...store].filter(([k])=>k===a||k.startsWith(String(like).replace(/%$/,''))).map(([key,value])=>({key,value}))};}});
const logs=[];stub('../src/host/logger',{log:(lvl,msg)=>logs.push(`${lvl}: ${msg}`)});
let bot;stub('../src/host/connection',{getBot:()=>bot});
stub('../src/host/pathfinder',{goals:{GoalBlock:class{constructor(x,y,z){Object.assign(this,{x,y,z});}},GoalNear:class{}}});
stub('../src/host/navigation',{navigate:async()=>{},ready:async()=>{}});
let handSelects=0;
stub('../src/automation/food',{ensureHandFood:async()=>true});
stub('../src/bot/safe-hand',{select:async b=>{handSelects++;b.quickBarSlot=0;return 0;},pickupSlots:(b,w)=>w.player.filter(s=>s!==w.handSlot),plainFood:()=>true});
// World: stone floor at y=63, air above.
let world,dump,boxContents,placed,events;
const key=p=>`${p.x},${p.y},${p.z}`;
const blk=(name,p)=>({name,position:p,boundingBox:name==='air'?'empty':'block',shapes:name==='air'?[]:[[0,0,0,1,1,1]]});
const item=(name,count,slot,full)=>({name,count,slot,components:full?[{type:'container',data:{contents:full.map(c=>c&&{itemId:1,itemCount:c})}}]:[]});
// Window over the bot inventory (slots 9..44) plus container slots 0..n-1.
function makeWindow(container){
 const off=container.length-9;const w={slots:[],selectedItem:null,inventoryStart:container.length,inventoryEnd:container.length+36,handSlot:container.length+27+0};
 container.forEach((it,i)=>{w.slots[i]=it&&{...it,slot:i};});
 for(let s=9;s<45;s++){const it=bot.inventory.slots[s];w.slots[s+off]=it&&{...it,slot:s+off};}
 w.player=Array.from({length:36},(_,i)=>container.length+i);
 w.containerItems=()=>w.slots.slice(0,container.length).filter(Boolean);
 w.commit=()=>{for(let s=9;s<45;s++){const it=w.slots[s+off];bot.inventory.slots[s]=it&&{...it,slot:s};}};
 return w;
}
function shiftToBot(w,slot){const it=w.slots[slot];if(!it)return 0;const free=[...w.player].reverse().find(s=>s!==w.handSlot&&!w.slots[s]);if(free==null)return 0;w.slots[free]={...it,slot:free};w.slots[slot]=null;w.commit();return it.count;}
const fp=i=>i&&(i.name+(i.components?.length&&i.components[0].data.contents.some(Boolean)?':full':''));
stub('../src/storage/transfer',{fp,snapshot(){},
 withWindow:async(b,c,fn)=>{const w=makeWindow(dump);try{return await fn(w);}finally{dump=w.slots.slice(0,dump.length);}},
 playerCount:(w,f)=>w.player.reduce((n,s)=>n+(fp(w.slots[s])===f?w.slots[s].count:0),0),
 shiftPickup:async(b,w,slot)=>shiftToBot(w,slot),
 shiftMany:async(b,w,slots)=>{for(const s of slots)shiftToBot(w,s);},
 totals:w=>{const t=new Map();for(const i of w.slots)if(i)t.set(i.name,(t.get(i.name)||0)+i.count);return t;},
 closeWindow:async(b,w)=>{if(w._box)boxContents=w.slots.slice(0,boxContents.length);bot.currentWindow=null;}});
stub('../src/bot/chest-access',{open:async(b,box)=>{events.push('open');assert.equal(b.quickBarSlot,0,'food is selected when opening');const w=makeWindow(boxContents);w._box=true;bot.currentWindow=w;return w;}});
const unpack=require('../src/automation/shulker-unpack');
function makeBot(){
 const slots=Array(46).fill(null);slots[36]={name:'bread',count:10,slot:36};
 const b={entity:{position:new Vec3(0.5,64,0.5),eyeHeight:1.62},quickBarSlot:0,currentWindow:null,game:{dimension:'overworld'},entities:{},
  inventory:{slots,selectedItem:null,items:()=>slots.filter(Boolean)},
  get heldItem(){return slots[36+this.quickBarSlot];},
  blockAt:p=>world.get(key(p))||blk(p.y<64?'stone':'air',p),
  world:{raycast:()=>null},
  async equip(it){const src=slots.findIndex(x=>x&&x===it||x&&x.slot===it.slot&&x.name===it.name);let d=[36,37,38,39,40,41,42,43,44].find(s=>!slots[s]);if(src>=36&&src<45)d=src;slots[d]={...slots[src],slot:d};if(d!==src)slots[src]=null;this.quickBarSlot=d-36;events.push('equip');},
  async lookAt(){},
  async placeBlock(ref,face){const p=ref.position.plus(face);const held=this.heldItem;assert.match(held.name,/shulker_box/);assert.equal(ref.name,'stone','placed on a plain block');
   world.set(key(p),blk(held.name,p));placed=p;boxContents=held.components[0].data.contents.map((c,i)=>c&&{name:'cobblestone',count:c.itemCount});
   if(held.count>1)held.count--;else slots[36+this.quickBarSlot]=null;events.push('place');},
  async dig(block){assert.equal(boxContents.filter(Boolean).length,0,'box is empty before breaking');world.delete(key(block.position));events.push('dig');
   const free=[...Array(36).keys()].map(i=>i+9).find(s=>s!==36&&!slots[s]);slots[free]={name:block.name,count:1,slot:free,components:[]};}
 };
 return b;
}
beforeEach(()=>{store.clear();logs.length=0;world=new Map();events=[];placed=null;handSelects=0;bot=makeBot();});

test('detects filled shulker boxes from the container component',()=>{
 assert.equal(unpack.filled(item('red_shulker_box',1,0,[32,null,5])),true);
 assert.equal(unpack.contents(item('shulker_box',1,0,[32,null,5])).length,2);
 assert.equal(unpack.filled(item('shulker_box',1,0,[null,null])),false);
 assert.equal(unpack.filled(item('shulker_box',1,0)),false);
 assert.equal(unpack.filled(item('chest',1,0,[3])),false);
});
test('setting is off by default and can be switched on',()=>{
 assert.equal(unpack.enabled(),false);unpack.setEnabled(true);assert.equal(unpack.enabled(),true);unpack.setEnabled(false);assert.equal(unpack.enabled(),false);
});
test('finds a spot on a plain solid block, never where the bot stands or on a chest',()=>{
 const spots=unpack.findSpot(bot);assert.ok(spots.length);
 for(const p of spots){assert.ok(!(p.x===0&&p.z===0),'not the bot\'s own block');assert.equal(p.y,64);}
 // Make every nearby floor a chest: no spot.
 for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)for(const y of [62,63,64])world.set(key(new Vec3(x,y,z)),blk(y===64?'air':'chest',new Vec3(x,y,z)));
 for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)world.set(key(new Vec3(x,63,z)),blk('chest',new Vec3(x,63,z)));
 assert.equal(unpack.findSpot(bot).length,0);
});
test('unpacks a filled box: place, empty, break, pick up, food stays in hand',async()=>{
 dump=[item('stone',64,0),item('blue_shulker_box',1,1,[64,null,10]),null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null];
 const r=await unpack.fromDump(bot,{id:1,name:'dump'});
 assert.equal(r.boxes,1);assert.equal(r.items,74);
 assert.deepEqual(events,['equip','place','open','dig']);
 const inv=bot.inventory.items();
 assert.equal(inv.filter(i=>i.name==='cobblestone').reduce((n,i)=>n+i.count,0),74);
 assert.equal(inv.filter(i=>i.name==='blue_shulker_box').length,1,'the empty box came back');
 assert.ok(!unpack.filled(inv.find(i=>i.name==='blue_shulker_box')));
 assert.equal(bot.inventory.slots[36].name,'bread','hand food untouched');assert.equal(bot.quickBarSlot,0);
 assert.equal(dump[0].name,'stone','other dump items are left for the normal sort');assert.equal(dump[1],null);
 assert.equal(store.has('storage_shulker_pending'),false,'nothing left pending');
 assert.equal(world.has(key(placed)),false,'box broken');
});
test('leaves a box packed when the bot has no room for its contents',async()=>{
 for(let s=9;s<45;s++)if(s!==36&&s>12)bot.inventory.slots[s]={name:'dirt',count:64,slot:s};
 dump=[item('shulker_box',1,0,[1,1,1,1,1,1]),...Array(26).fill(null)];
 const r=await unpack.fromDump(bot,{id:1,name:'dump'});
 assert.equal(r.boxes,0);assert.match(r.reason,/not enough free slots/);assert.deepEqual(events,[]);
});
test('a box left placed by an interrupted run is finished first',async()=>{
 const p=new Vec3(2,64,0);world.set(key(p),blk('shulker_box',p));boxContents=[{name:'cobblestone',count:5},null];
 store.set('storage_shulker_pending',JSON.stringify({x:2,y:64,z:0,name:'shulker_box',dimension:'overworld'}));
 dump=Array(27).fill(null);
 const r=await unpack.fromDump(bot,{id:1,name:'dump'});
 assert.equal(r.boxes,1);assert.equal(store.has('storage_shulker_pending'),false);
 assert.equal(bot.inventory.items().filter(i=>i.name==='shulker_box').length,1);
});

// 1.26.12: packed boxes (wait for a clear moment, name a box that wasn't picked up and who has it).
const roster=require('../src/storage/roster');
const packedBox=n=>({name:'shulker_box',count:1,components:[{type:'container',data:{contents:[{itemId:1,itemCount:n}]}}]});
function setupPacked(){
 Object.assign(unpack._pickup,{settleMs:5,pollMs:2,clearMs:40,clearWaitMs:3000});
 roster.reset();
 const p=new Vec3(2,64,0);world.set(key(p),blk('shulker_box',p));return p;
}
const giveBox=n=>async b=>{world.delete(key(b.position));const s=bot.inventory.slots;const free=[...Array(36).keys()].map(i=>i+9).find(k=>k!==36&&!s[k]);s[free]={...packedBox(n),slot:free};};
const dropBox=async b=>{world.delete(key(b.position));};
const others=list=>{let connect;roster.install({onConnect:fn=>{connect=fn;},isStorageBot:id=>list.some(o=>o.id===id&&o.storage)});
 for(const o of list)connect({username:o.name,inventory:{items:()=>o.items||[]},once(){}},{id:o.id,name:o.name});};
test('a packed box waits for a bot walking nearby, and is broken once it stops',async()=>{
 const p=setupPacked();let stoppedAt=0,digAt=0,steps=0;
 const walker={id:7,username:'walker',position:new Vec3(8.5,64,0)};bot.players={walker:{entity:walker}};
 const t=setInterval(()=>{if(steps++<8)walker.position=walker.position.offset(-0.3,0,0);else if(!stoppedAt)stoppedAt=Date.now();},20);
 const dig=giveBox(64);bot.dig=async b=>{digAt=Date.now();return dig(b);};
 const stages=[];
 try{const r=await unpack.breakAndCollect(bot,p,'shulker_box',s=>stages.push(s.stage),{filled:true,expect:{name:'cobblestone',count:64,label:'64 Cobblestone'}});
  assert.equal(r.collected,true);}finally{clearInterval(t);}
 assert.ok(stoppedAt&&digAt>=stoppedAt,'broken only after the walker stopped');
 assert.ok(stages.some(s=>/waiting for walker to move away/.test(s)));
});
test('a bot standing still a few blocks away does not hold up breaking a packed box',async()=>{
 const p=setupPacked();bot.players={idle:{entity:{id:8,username:'idle',position:new Vec3(6,64,0)}}};
 bot.dig=giveBox(64);const t0=Date.now();
 const r=await unpack.breakAndCollect(bot,p,'shulker_box',()=>{},{filled:true,expect:{name:'cobblestone',count:64}});
 assert.equal(r.collected,true);assert.ok(Date.now()-t0<1000,'no long wait for a bot that stands still');
});
test('a packed box another bot picked up: the error names that bot and what was in the box',async()=>{
 const p=setupPacked();others([{id:13,name:'HelperBot1',items:[{...packedBox(1728),slot:20}]},{id:4,name:'HelperBot2',items:[{...packedBox(64),slot:9}]}]);
 bot.dig=dropBox;
 await assert.rejects(unpack.breakAndCollect(bot,p,'shulker_box',()=>{},{filled:true,expect:{name:'oak_log',count:1728,label:'1728 Oak Log'}}),/\(1728 Oak Log\) at 2,64,0 but HelperBot1 picked it up/);
 const notes=JSON.parse(store.get('storage_missed_box_pickups'));
 assert.equal(notes.at(-1).holder,'HelperBot1');assert.equal(notes.at(-1).contents,'1728 Oak Log');assert.equal(notes.at(-1).spot,'2,64,0');
 roster.reset();
});
test('a packed box another bot picked up: that bot is asked to bring it to the dump chest',async()=>{
 const shared=globalThis.TorikBotShared=globalThis.TorikBotShared||{},old=shared.homeDump,asked=[];
 const run=()=>{const p=setupPacked();others([{id:13,name:'HelperBot1',items:[{...packedBox(1728),slot:20}]}]);bot.dig=dropBox;
  return unpack.breakAndCollect(bot,p,'shulker_box',()=>{},{filled:true,expect:{name:'oak_log',count:1728,label:'1728 Oak Log'}});};
 try{
  shared.homeDump={sendHome:id=>{asked.push(id);return {message:'going'};}};
  const r=await run();assert.deepEqual(asked,[13]);assert.equal(r.holder,'HelperBot1');assert.equal(r.sentHome,true);
  shared.homeDump={sendHome:()=>{throw Error('not in the world');}};
  await assert.rejects(run(),/HelperBot1 picked it up/,'still an error when it cannot go');
 }finally{if(old===undefined)delete shared.homeDump;else shared.homeDump=old;roster.reset();}
});
test('a packed box a storage helper picked up is left to it to sort into storage',async()=>{
 const p=setupPacked();others([{id:21,name:'Miner_01',storage:true,items:[{...packedBox(1728),slot:12}]}]);
 bot.dig=dropBox;
 const r=await unpack.breakAndCollect(bot,p,'shulker_box',()=>{},{filled:true,expect:{name:'oak_log',count:1728,label:'1728 Oak Log'}});
 assert.equal(r.collected,false);assert.equal(r.holder,'Miner_01');
 assert.equal(store.has('storage_shulker_pending'),false,'nothing left pending');
 roster.reset();
});
test('a packed box nobody has: the error names the contents and says it may be lost',async()=>{
 const p=setupPacked();others([{id:5,name:'other',items:[]}]);
 bot.dig=dropBox;
 await assert.rejects(unpack.breakAndCollect(bot,p,'shulker_box',()=>{},{filled:true,expect:{name:'oak_log',count:1728,label:'1728 Oak Log'}}),/\(1728 Oak Log\) at 2,64,0 but could not pick it up; none of the bots has it, so it may be lost/);
 assert.equal(JSON.parse(store.get('storage_missed_box_pickups')).at(-1).holder,null);
 roster.reset();
});
test('a missed box is taken off the list once its bot no longer carries it, and an old entry sends nobody home',()=>{
 const shared=globalThis.TorikBotShared=globalThis.TorikBotShared||{},old=shared.homeDump,asked=[];shared.homeDump={sendHome:id=>asked.push(id)};
 const e=(holder,contents)=>({box:'shulker_box',contents,holder});
 setupPacked();others([{id:1,name:'Done',items:[{...packedBox(64),slot:9}]},{id:2,name:'Carries',items:[{...packedBox(1728),slot:9}]}]);
 store.set('storage_missed_box_pickups',JSON.stringify([e('Done','1728 Arrow'),e('Carries','1728 Arrow'),e('Offline','1728 Arrow'),e(null,'1728 Arrow')]));
 try{
  assert.equal(unpack.clearReturned(),1);
  assert.deepEqual(JSON.parse(store.get('storage_missed_box_pickups')).map(x=>x.holder),['Carries','Offline',null]);
  assert.equal(unpack.clearReturned(),0);assert.deepEqual(asked,[]);
 }finally{if(old===undefined)delete shared.homeDump;else shared.homeDump=old;roster.reset();}
});
test('the list of missed pick-ups keeps the last 20',async()=>{
 store.set('storage_missed_box_pickups',JSON.stringify(Array.from({length:20},(_,i)=>({n:i}))));
 const p=setupPacked();bot.dig=dropBox;
 await assert.rejects(unpack.breakAndCollect(bot,p,'shulker_box',()=>{},{filled:true,expect:{name:'oak_log',count:1728,label:'1728 Oak Log'}}),/could not pick it up$/);
 const list=JSON.parse(store.get('storage_missed_box_pickups'));
 assert.equal(list.length,20);assert.equal(list[0].n,1);assert.equal(list.at(-1).contents,'1728 Oak Log');
});
// storage 1.27.0: a packing box right next to another bot boxed a storage bot in.
test('a packing box goes right next to another bot only when no other spot is free',()=>{
 // Two free spots, both near the other bot: one right next to it (and closer to this bot), one a little further away.
 for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++){if((x===1&&z===0)||(x===1&&z===-1)||(x===0&&z===0))continue;for(const y of [64,65])world.set(key(new Vec3(x,y,z)),blk('stone',new Vec3(x,y,z)));}
 bot.players={helper:{entity:{id:9,username:'helper',position:new Vec3(2.5,64,1.5)}}};
 assert.deepEqual(unpack.findSpot(bot).map(p=>`${p.x},${p.z}`),['1,-1','1,0']);
});
