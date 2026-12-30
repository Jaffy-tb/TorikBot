// Made-up flooded caves with a ceiling, and a bot with the real physics and nothing but the rescue: no
// server, no commands, nothing to dig with, and a clock of its own, so that hundreds take seconds.
// node test/caves.js <rescue.js> <first> <last> [v]: how many bots drown where air can be reached.
const {Vec3}=require("vec3"); const V="1.21.4"; const reg=require("prismarine-registry")(V); const Block=require("prismarine-block")(reg); const {Physics,PlayerState}=require("prismarine-physics"); const EE=require("events");
const [,,file,a,b,verb]=process.argv; const createRescue=require(require("path").resolve(file));
// virtual clock
let now=1e9, timers=[], tid=0; const realImm=setImmediate; Date.now=()=>now; global.setTimeout=(f,ms=0,...x)=>{const t={f:()=>f(...x),at:now+ms,id:++tid,unref(){return t}};timers.push(t);return t}; global.clearTimeout=t=>{timers=timers.filter(x=>x!==t)}; 
const flush=()=>new Promise(r=>realImm(r));
function rng(s){return()=>{s|=0;s=s+0x6D2B79F5|0;let t=Math.imul(s^s>>>15,1|s);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
const B=(n,p)=>{const d=reg.blocksByName[n];return Block.fromStateId(d.defaultState+(p||0),0)};
async function one(seed){ const r=rng(seed); const N=18,H=14, w=new Map(), k=(x,y,z)=>x+","+y+","+z;
  // a cave: random blobs of open cells, flooded up to a level, one side dry
  const open=new Set(); let c=[9,6,9]; const steps=40+r()*160|0; for(let i=0;i<steps;i++){ open.add(k(...c)); if(r()<.55) open.add(k(c[0],c[1]+1,c[2])); const d=r()*6|0, st=[[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,-1,0]][d]; const q=c.map((v,j)=>v+st[j]); if(q[0]>0&&q[0]<N-1&&q[2]>0&&q[2]<N-1&&q[1]>1&&q[1]<H-1) c=q; }
  const level=4+r()*6|0, extras=["pointed_dripstone","stone_slab","cobblestone_stairs","kelp_plant","seagrass","glow_lichen","dirt_path","mossy_cobblestone_wall","lily_pad"];
  const get=(x,y,z)=>w.get(k(x,y,z));
  for(let x=0;x<N;x++)for(let y=0;y<H;y++)for(let z=0;z<N;z++){ const o=open.has(k(x,y,z)); let n=o?(y<=level?"water":"air"):"stone", p=0; if(o&&y===level&&r()<.15) p=1+r()*7|0;   // flowing
    if(o&&r()<.06){ n=extras[r()*extras.length|0]; p=0; } const bl=B(n,p); w.set(k(x,y,z),bl); }
  const blockAt=p=>{const x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z); const g=w.get(k(x,y,z)); const bl=g||(y<0||y>=H||x<0||z<0||x>=N||z>=N?B("stone"):null); if(!bl)return null; const o=Object.create(bl); o.position=new Vec3(x,y,z); return o};
  const wets=[...open].map(s=>s.split(",").map(Number)).filter(([x,y,z])=>get(x,y,z).name==="water"&&get(x,y+1,z)?.name==="water"); if(!wets.length) return null; const s=wets[r()*wets.length|0];
  const bot=new EE(); const control={forward:false,back:false,left:false,right:false,jump:false,sprint:false,sneak:false};
  Object.assign(bot,{version:V,registry:reg,world:{getBlock:blockAt},blockAt,entities:{},controlState:control,health:20,food:20,oxygenLevel:12,inventory:{slots:[]},jumpTicks:0,jumpQueued:false,fireworkRocketDuration:0,game:{dimension:"overworld"},
    entity:{position:new Vec3(s[0]+.5,s[1]+.05,s[2]+.5),velocity:new Vec3(0,0,0),yaw:0,pitch:0,eyeHeight:1.62,onGround:false,isInWater:true,isInLava:false,isInWeb:false,isCollidedHorizontally:false,isCollidedVertically:false,attributes:{},effects:{},metadata:[0],elytraFlying:false},
    setControlState(c,v){control[c]=v},clearControlStates(){for(const c in control)control[c]=false},look(y,p){bot.entity.yaw=y;bot.entity.pitch=p;return Promise.resolve()},chat(m){said.push(m)},dig:()=>{dug++;return Promise.reject(new Error("no"))},stopDigging(){},placeBlock:()=>Promise.reject(new Error("no"))});
  const said=[], lines=[]; let dug=0; const phys=Physics(reg,bot.world);
  const nap=ms=>new Promise(r=>setTimeout(r,ms)), opts={rescue:true,rescueFight:false,traceReturnCommand:"/home",traceHideCommand:"/spawn",fleeCommand:"/rtp",fleeReturnHealth:18};
  const guard={bot,id:1,closed:false,options:opts,hold:{take(){},drop(){},anyway:f=>f()},log:(l,t)=>lines.push(t),mobs:{within:()=>[],stale(){}},flee:{active:()=>false},hide:{active:()=>false},overrides:{owners:()=>[],set(){},clear(){}},hands:{carried:()=>[],slots:()=>[],exclusive:f=>f(),hold:async()=>{},back:async()=>{}},atBase:()=>false,mayNotDig:()=>false,nearHome:()=>false,home:()=>null,goHome:async()=>true,nap,inTime:p=>p,limited:p=>p,stopMoving(){bot.clearControlStates()},refresh(){},shared:()=>({}),who:{}};
  const res=createRescue(guard); let air=240, trace=[], free=0, dead=false, t=0; 
  for(;t<600;t++){ now+=50; for(;;){ const d=timers.filter(x=>x.at<=now).sort((p,q)=>p.at-q.at)[0]; if(!d)break; timers=timers.filter(x=>x!==d); d.f(); await flush(); }
    try{ phys.simulatePlayer(new PlayerState(bot,control),bot.world).apply(bot) }catch(e){ return {seed,err:e.message} }
    bot.emit("physicsTick"); await flush(); if(t%5===0) res.run(opts); await flush();
    const e=bot.entity.position.offset(0,1.62,0), eb=blockAt(e); const under=eb&&(/^(water|kelp|kelp_plant|seagrass)$/.test(eb.name)); if(under){air--; if(air<=-20){air=0;bot.health-=2}} else {air=Math.min(300,air+4); }
    bot.oxygenLevel=Math.max(0,Math.round(air/15)); if(bot.health<=0){dead=true;break} free=under?0:free+1; if(free>=100)break;
    if(verb&&t%10===0) trace.push(`${(t/20).toFixed(1)}s ${bot.entity.position.x.toFixed(2)},${bot.entity.position.y.toFixed(2)},${bot.entity.position.z.toFixed(2)} ${Object.keys(control).filter(c=>control[c])} air ${bot.oxygenLevel} ${under?"under":""}`); }
  // truth: is air reachable by swimming at all (cells two high of open)?
  const pass=(x,y,z)=>{const q=w.get(k(x,y,z));return q&&q.boundingBox==="empty"}; const st=[s],had=new Set([k(...s)]); let reach=false; for(const [x,y,z] of st){ if(w.get(k(x,y+1,z))?.name==="air"){reach=true;break} if(w.get(k(x,y,z)).name!=="water"&&w.get(k(x,y+1,z))?.name!=="water") continue; for(const [i,j,l] of [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,-1,0]]){const q=[x+i,y+j,z+l];if(!had.has(k(...q))&&pass(...q)&&pass(q[0],q[1]+1,q[2])){had.add(k(...q));st.push(q)}} }
  bot.removeAllListeners(); timers=[]; res.stop?.();
  return {seed,reach,dead,secs:t/20,h:bot.health,dug,said:said.length,trace,lines,w,pos:bot.entity.position,start:s,get,control:{...control}} }
(async()=>{ const sum={n:0,reach:0,dead:0,slow:0,err:0,secs:0}, bad=[]; for(let i=+a;i<+b;i++){ const o=await one(i); if(!o)continue; if(o.err){sum.err++;if(verb)console.log(o);continue} sum.n++; if(!o.reach)continue; sum.reach++; sum.secs+=o.secs; if(o.dead){sum.dead++;bad.push(i)} else if(o.h<20){sum.slow++;bad.push(-i)}
  if(verb){ console.log(o.lines.join("\n")+"\n"+o.trace.join("\n")+`\nstart ${o.start} dug ${o.dug} said ${o.said} dead ${o.dead}`); const p=o.pos.floored(); for(let y=p.y+3;y>=p.y-1;y--){ console.log("y"+y); for(let z=p.z-3;z<=p.z+3;z++) console.log([...Array(7).keys()].map(d=>{const q=o.get(p.x-3+d,y,z);return ((q?.name||"-").slice(0,5)+(q?.metadata&&q.name==="water"?q.metadata:"")).padEnd(7)}).join("")) } } }
  sum.secs=(sum.secs/sum.reach).toFixed(2); console.log(JSON.stringify(sum),bad.slice(0,30).join(" ")); process.exit(); })();
