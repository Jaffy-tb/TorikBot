require('./helpers/host');const {test,beforeEach}=require('node:test');const assert=require('node:assert/strict');
const Module=require('node:module');const originalLoad=Module._load;
class Vec3{constructor(x,y,z){Object.assign(this,{x,y,z});}offset(x,y,z){return new Vec3(this.x+x,this.y+y,this.z+z);}minus(v){return this.offset(-v.x,-v.y,-v.z);}scaled(n){return new Vec3(this.x*n,this.y*n,this.z*n);}distanceTo(v){return Math.hypot(this.x-v.x,this.y-v.y,this.z-v.z);}floored(){return new Vec3(Math.floor(this.x),Math.floor(this.y),Math.floor(this.z));}}
class GoalBlock{constructor(x,y,z){Object.assign(this,{x,y,z});}}class GoalCompositeAny{constructor(goals){this.goals=goals;}}
Module._load=function(name,...args){if(name==='vec3')return {Vec3};if(name==='mineflayer-pathfinder'||name==='../host/pathfinder')return {goals:{GoalBlock,GoalCompositeAny,GoalNear:GoalBlock}};return originalLoad.call(this,name,...args);};
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const full=[[0,0,0,1,1,1]],key=p=>`${p.x},${p.y},${p.z}`;
const blocks=new Map();let walks,opened,nav;
const origin=new Vec3(-1000,64,-2000);
function block(p,name,shapes=full,properties={}){const b={position:p,name,shapes,getProperties:()=>properties};blocks.set(key(p),b);return b;}
const bot={entity:{position:origin.offset(-3.5,0,.5),onGround:true,eyeHeight:1.62},inventory:{slots:Array(46).fill(null)},quickBarSlot:0,get heldItem(){return this.inventory.slots[36+this.quickBarSlot];},setQuickBarSlot(q){this.quickBarSlot=q;},registry:{foodsByName:{bread:{foodPoints:5}}},game:{dimension:'overworld'},blockAt(p){p=p.floored();return blocks.get(key(p))||{name:'air',position:p,shapes:[]};},async openContainer(b,d,c){opened={b,d,c};return {title:'Chest'};},world:{raycast(eye,dir,range){let best=null;for(const b of blocks.values())for(const shape of b.shapes){let near=-Infinity,far=Infinity,face=-1;for(const [i,axis] of ['x','y','z'].entries()){const low=b.position[axis]+shape[i],high=b.position[axis]+shape[i+3],v=dir[axis],p=eye[axis];if(Math.abs(v)<1e-10){if(p<low||p>high){near=Infinity;break;}continue;}let t1=(low-p)/v,t2=(high-p)/v;const entry=Math.min(t1,t2),exit=Math.max(t1,t2);if(entry>near){near=entry;face=axis==='x'?(v>0?4:5):axis==='y'?(v>0?0:1):(v>0?2:3);}far=Math.min(far,exit);}if(near>=0&&near<=far&&near<=range&&(!best||near<best.t))best={...b,face,t:near,intersect:eye.offset(dir.x*near,dir.y*near,dir.z*near)};}return best;}}};
stub('../src/automation/food',{getSettings:()=>({exclusions:['golden_apple','enchanted_golden_apple']})});stub('../src/config/settings',{storageMinY:63});stub('../src/host/logger',{log(){}});stub('../src/host/connection',{getBot:()=>bot});stub('../src/host/navigation',{ready:async()=>{},navigate:async(b,g,opts)=>{walks++;await nav(b,g,opts);}});
const access=require('../src/bot/chest-access');Module._load=originalLoad;
const cancel=require('../src/host/cancellation');
const chest={id:42,name:'Bring-To',role:'bringto',x:origin.x,y:origin.y,z:origin.z};
beforeEach(()=>{blocks.clear();bot.inventory.slots.fill(null);bot.quickBarSlot=0;walks=0;opened=null;cancel.end();bot.entity.position=origin.offset(-3.5,0,.5);nav=async()=>{throw Error('No path');};block(origin,'chest',[[.0625,0,.0625,.9375,.875,.9375]],{type:'single',facing:'north'});});
test('visible chest can open from side beyond the old two-block goal',async()=>{await access.open(bot,chest);assert.equal(walks,0);assert.equal(opened.d.x,-1);assert.ok(Math.abs(opened.c.x-.0625)<1e-6);});
test('glass is a solid floor but a glass wall blocks the ray',()=>{for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)block(origin.offset(x,-1,z),'glass');const valid=access.standingCandidates(bot,access.halves(bot,origin));assert.ok(valid.some(p=>key(p)===key(origin.offset(-3,0,0))));block(origin.offset(-2,0,0),'glass');block(origin.offset(-2,1,0),'glass');assert.equal(access.visibleHit(bot,bot.entity.position,access.halves(bot,origin)),null);});
test('approach uses alternative standing positions and accepts real reach after noPath',async()=>{for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)block(origin.offset(x,-1,z),'glass');bot.entity.position=origin.offset(-8.5,0,.5);nav=async(b,g)=>{assert.ok(g.goals.length>1);if(walks===1)throw Error('No path');b.entity.position=origin.offset(.5,0,-2.5);throw Error('Pathfinder ended outside goal');};await access.open(bot,chest);assert.equal(walks,2);assert.ok(opened.d.z===-1||opened.d.y===1);});
test('double chest resolves only its correct connected half, including large negative coordinates',()=>{block(origin,'chest',full,{facing:'north',type:'left'});block(origin.offset(1,0,0),'chest',full,{facing:'north',type:'right'});block(origin.offset(-1,0,0),'chest',full,{facing:'north',type:'right'});assert.deepEqual(access.halves(bot,origin).map(b=>key(b.position)),[key(origin),key(origin.offset(1,0,0))]);assert.equal(key(access.canonical(bot,origin.offset(1,0,0))),key(origin));});
test('below-minimum-Y chest is rejected without navigation or clicking',async()=>{await assert.rejects(access.open(bot,{...chest,y:62}),/excluded below Y/);assert.equal(walks,0);assert.equal(opened,null);});

test('chest access switches away from custom held item to food before opening',async()=>{bot.inventory.slots[36]={name:'stick',count:1,components:[{type:'custom_data',data:{foo:1}}]};bot.inventory.slots[39]={name:'bread',count:16};await access.open(bot,chest);assert.equal(bot.quickBarSlot,3);assert.equal(bot.heldItem.name,'bread');assert.ok(opened);});
test('no allowed food or empty hotbar slot blocks chest interaction safely',async()=>{for(let q=0;q<9;q++)bot.inventory.slots[36+q]={name:'stick',count:1};await assert.rejects(access.open(bot,chest),/No safe hotbar slot/);assert.equal(opened,null);});
test('ignored chest does not open or navigate',async()=>{await assert.rejects(access.open(bot,{...chest,role:'ignore'}),/ignored/);assert.equal(opened,null);assert.equal(walks,0);});
test('carpet floors, slabs and standing on chests count as places to stand',()=>{
 const spot=origin.offset(-2,0,0),k=key(spot);
 // Carpet on a stone floor: the feet block is a thin carpet.
 block(spot.offset(0,-1,0),'stone');block(spot,'white_carpet',[[0,0,0,1,.0625,1]]);
 assert.ok(access.standingCandidates(bot,access.halves(bot,origin)).some(p=>key(p)===k),'carpet');
 blocks.delete(k);
 // A bottom slab as the floor.
 block(spot.offset(0,-1,0),'stone_slab',[[0,0,0,1,.5,1]]);
 assert.ok(access.standingCandidates(bot,access.halves(bot,origin)).some(p=>key(p)===k),'slab');
 // Standing on top of another chest.
 block(spot.offset(0,-1,0),'chest',[[.0625,0,.0625,.9375,.875,.9375]]);
 assert.ok(access.standingCandidates(bot,access.halves(bot,origin)).some(p=>key(p)===k),'chest top');
});
test('a spot another bot stands in is skipped, and the error says who is in the way and what surrounds the chest',async()=>{
 // Floor everywhere; walls on every side of the chest except west, so only spots west of it can see it.
 for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)block(origin.offset(x,-1,z),'stone');
 for(const [x,z] of [[1,0],[0,1],[0,-1]])for(const y of [0,1])block(origin.offset(x,y,z),'stone');block(origin.offset(0,1,0),'stone');
 const all=access.standingCandidates(bot,access.halves(bot,origin));assert.ok(all.length>0);
 bot.entities={a:{type:'player',username:'Fisher1',position:all[0].offset(.5,0,.5)}};
 const left=access.standingCandidates(bot,access.halves(bot,origin));assert.equal(left.length,all.length-1,'occupied spot skipped');
 // Everyone's spot taken: the error names them.
 bot.entities=Object.fromEntries(all.map((p,i)=>[i,{type:'player',username:'Bot'+i,position:p.offset(.5,0,.5)}]));
 bot.entity.position=origin.offset(-12.5,0,.5);
 await assert.rejects(access.open(bot,chest),e=>/No unobstructed standing position: \d+ spots .* can see the chest \(Bot\d+.* are standing in them\)\. Next to the chest: .*east: stone/.test(e.message)&&/west: air/.test(e.message));
 bot.entities={};
});
test('a chest walled in by other chests opens from its one open side, even without a clear ray',async()=>{
 const shape=[[.0625,0,.0625,.9375,.875,.9375]];
 for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)block(origin.offset(x,-1,z),'stone');
 for(const [x,y,z] of [[1,0,0],[0,0,1],[0,0,-1],[0,1,0]])block(origin.offset(x,y,z),'chest',shape,{type:'single',facing:'west'});
 const r=access.reachHit(bot,access.halves(bot,origin));
 bot.entity.position=origin.offset(-1.5,0,.5);
 const h=access.reachHit(bot,access.halves(bot,origin));assert.equal(h.direction.x,-1,'west side');assert.equal(h.cursor.x,0);
 bot.entity.position=origin.offset(2.5,0,.5);assert.equal(access.reachHit(bot,access.halves(bot,origin)),null,'not from behind');
 // Walking ends a little off-centre where the ray clips a neighbour: it still opens.
 bot.entity.position=origin.offset(-8.5,0,.5);
 nav=async b=>{b.entity.position=origin.offset(-1.05,0,1.2);throw Error('Pathfinder ended outside goal');};
 await access.open(bot,chest);assert.equal(opened.d.x,-1);
});
test('an open click the server ignores is tried again (1.23.1)',async()=>{
 const orig=bot.openContainer;let calls=0;bot.openContainer=async function(b,d,c){calls++;if(calls===1)return new Promise(()=>{});opened={b,d,c};return {title:'Chest'};};
 const t0=Date.now();try{const w=await access.open(bot,chest);assert.equal(w.title,'Chest');assert.equal(calls,2);}finally{bot.openContainer=orig;}
 assert.ok(Date.now()-t0>=7000,'waited for the first click to time out');
});
// 1.28.1: "No path to the goal!" from a scan two minutes after a restart named no chest.
test('a chest whose chunk is still on its way is waited for; a failed walk names the chest',async()=>{
 const blockAt=bot.blockAt,old={...access._chunkWait};access._chunkWait.ms=1;let looks=0,loadsAfter=5;
 bot.blockAt=function(p){return key(p.floored())===key(origin)&&looks++<loadsAfter?null:blockAt.call(this,p);};
 try{
  await access.open(bot,chest);assert.equal(walks,0,'no walk needed');assert.ok(opened);
  opened=null;looks=0;loadsAfter=Infinity;nav=async()=>{throw Error('No path to the goal!');};
  await assert.rejects(access.open(bot,chest),e=>e.code==='TOO_FAR'&&/Bring-To/.test(e.message)&&/last walk: No path to the goal!/.test(e.message));
  assert.equal(walks,1);assert.equal(opened,null);
  bot.entity.position=origin.offset(-500.5,0,.5);looks=0;await assert.rejects(access.open(bot,chest),/too far away/);assert.ok(looks<10,'no waiting for a chest far away');
 }finally{bot.blockAt=blockAt;Object.assign(access._chunkWait,old);}
});
// 1.29.5: one shut-in bot gave a differently worded error for every chest.
test('a bot with no way to any chest says so in the same words for each of them',async()=>{
 const floors=()=>{for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)block(origin.offset(x,-1,z),'stone');};
 const fail=async()=>{bot.entity.position=origin.offset(-12.5,0,.5);nav=async()=>{throw Error('No path to the goal!');};let m;await assert.rejects(access.open(bot,chest),e=>{m=e.message;return true;});return m;};
 floors();const a=await fail();block(origin.offset(1,0,0),'cobblestone');block(origin.offset(0,1,0),'chest');const b=await fail();
 assert.match(a,/^Cannot access Bring-To \(#42, bringto, .*\): the bot finds no way there from /);assert.equal(a,b);
});
test('after going home for want of a way it walks to the same chest again, once',async()=>{
 const home=require('../src/bot/go-home'),real=home.wayBackIn;let trips=0;
 for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)block(origin.offset(x,-1,z),'stone');
 bot.entity.position=origin.offset(-12.5,0,.5);nav=async()=>{throw Error('No path to the goal!');};
 try{
  home.wayBackIn=async()=>{trips++;return true;};
  await assert.rejects(access.open(bot,chest),/finds no way there/);assert.equal(trips,1);
  home.wayBackIn=async b=>{trips++;b.entity.position=origin.offset(-3.5,0,.5);return true;};
  await access.open(bot,chest);assert.equal(trips,2);assert.ok(opened);
 }finally{home.wayBackIn=real;}
});

// 1.29.14: on 2026-12-30 the server stood still for a while and answered both of the bot's clicks after it.
// The second window replaced the first in the middle of the work, or stayed open after it, and then the
// queue started nothing for 19 minutes. This server handles the bot's packets in order, except while it
// stands still, and every click that reaches it opens a new window.
function slowServer({stallMs,answers=true,ignore=0}){
 const {EventEmitter}=require('node:events');const c=new EventEmitter(),old={open:bot.openContainer,write:bot._client,close:bot.closeWindow};
 const until=Date.now()+stallMs,waiting=[],closed=[];let id=0,clicks=0,left=ignore;
 const run=()=>{while(Date.now()>=until&&waiting.length)waiting.shift()();};const packet=fn=>{waiting.push(fn);setTimeout(run,Math.max(0,until-Date.now())+2);};
 const wins=new EventEmitter();
 c.write=name=>{if(name==='client_command'&&answers)packet(()=>c.emit('statistics',{entries:[]}));};
 bot._client=c;bot.closeWindow=w=>{closed.push(w.id);if(bot.currentWindow===w)bot.currentWindow=null;};
 bot.openContainer=()=>{clicks++;const got=new Promise(r=>wins.once('open',r));
  packet(()=>{if(left>0){left--;return;}const w={id:++id,title:'Chest',slots:[],selectedItem:null};bot.currentWindow=w;c.emit('open_window',{windowId:w.id});wins.emit('open',w);});return got;};
 return {closed,clicks:()=>clicks,opened:()=>id,settle:()=>new Promise(r=>setTimeout(r,Math.max(0,until-Date.now())+60)),
  restore(){bot.openContainer=old.open;bot._client=old.write;bot.closeWindow=old.close;bot.currentWindow=null;}};
}
test('a click the server answers late is not made twice, so no second window is left open (1.29.14)',async()=>{
 const s=slowServer({stallMs:9500});
 try{const w=await access.open(bot,chest);await s.settle();
  assert.equal(s.clicks(),1);assert.equal(s.opened(),1);assert.equal(bot.currentWindow,w,'the window open() gave is the one that is open');
  w.close();assert.equal(bot.currentWindow,null);assert.deepEqual(s.closed,[1]);
 }finally{s.restore();}
});
test('a click the server did ignore is made again once the server says it has dealt with it (1.29.14)',async()=>{
 const s=slowServer({stallMs:0,ignore:1});
 try{const w=await access.open(bot,chest);assert.equal(s.clicks(),2);assert.equal(s.opened(),1);assert.equal(bot.currentWindow,w);}finally{s.restore();}
});
test('when the server never said so in time, the window of the last click is the one used (1.29.14)',async()=>{
 const ms=access._answerWait.ms;access._answerWait.ms=300;const s=slowServer({stallMs:10500});
 try{const w=await access.open(bot,chest);await s.settle();assert.equal(s.clicks(),2);assert.equal(s.opened(),2);assert.equal(bot.currentWindow,w);assert.equal(w.id,2);
  w.close();assert.equal(bot.currentWindow,null);
 }finally{access._answerWait.ms=ms;s.restore();}
});
test('a late window nobody waits for is closed before the next chest; one in use or with a cursor item is not (1.29.14)',async()=>{
 const s=slowServer({stallMs:0});
 try{
  const stray={id:90,selectedItem:null};bot.currentWindow=stray;const w=await access.open(bot,chest);assert.deepEqual(s.closed,[90]);assert.equal(bot.currentWindow,w);
  await assert.rejects(access.open(bot,chest),/already active/);assert.equal(bot.currentWindow,w);
  bot.currentWindow={id:91,selectedItem:{name:'diamond',count:1}};await assert.rejects(access.open(bot,chest),/already active/);assert.deepEqual(s.closed,[90]);
 }finally{s.restore();}
});

// 1.29.16: the third click ended the session when it timed out, so a scan stopped at the same chest every time.
test('a chest the server keeps shut: no new session, one click when a block stands on its lid (1.29.16)',async()=>{
 const connection=require('../src/host/connection'),old=connection.resetSession;let resets=0;connection.resetSession=()=>{resets++;};const network=cancel.network;cancel.network=async(fn,...a)=>{resets++;return network(fn,...a);};
 const s=slowServer({stallMs:0,ignore:99});
 try{
  block(origin.offset(0,1,0),'cobbled_deepslate');const t0=Date.now();
  await assert.rejects(access.open(bot,chest),/did not open: cobbled_deepslate stands on its lid at .*put a slab or glass there/);assert.equal(s.clicks(),1);assert.equal(resets,0);assert.ok(Date.now()-t0<6000);
  assert.ok(require('../src/storage/shut-chests').resting(chest));
  blocks.delete(key(origin.offset(0,1,0)));await assert.rejects(access.open(bot,chest),/clicked 3 times; the server got the clicks but keeps it shut/);assert.equal(s.clicks(),4);assert.equal(resets,0);
 }finally{s.restore();cancel.network=network;connection.resetSession=old;}
 await access.open(bot,chest);assert.equal(require('../src/storage/shut-chests').resting(chest),null,'and it counts as fine again once it opens');
});
