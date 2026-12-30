// Storage bots far from the storage chests go home before storage work (storage 1.24.3).
// the owner's log: a storage helper (or the storage bot after hiding at /spawn) tried to open chests
// far away and every one failed at once with "No supported container" (the chunk
// wasn't loaded). Uses the home trip settings of the Drop inventory page (home command, /rtp,
// home spot) and the shared /home-standing-still helper.
const {Vec3}=require('vec3');
const db=require('../host/database');
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const bridge=require('../host/bridge');
const NEAR=96;
const DEFAULTS={tripMethod:'home',homeCommand:'/home',rtpCommand:'/rtp',homeSpot:null,tripWaitSeconds:10};
// Another storage (core storages/index.js) has the same commands, but not the main base's home spot.
function tripConfig(){const own=bridge.get().own;if(own?.trip)return Object.fromEntries(Object.entries({...DEFAULTS,...own.trip()}).map(([k,v])=>[k,v??DEFAULTS[k]]));try{return {...DEFAULTS,...JSON.parse(db.prepare("SELECT value FROM settings WHERE key='inventory_drop_config'").get()?.value||'{}')};}catch{return {...DEFAULTS};}}
// The nearest enabled Storage or Drop-Off chest and how far it is (Infinity: chunk not loaded).
function nearest(bot){
 const chests=require('../storage/chest-registry').list().filter(c=>c.enabled&&['storage','dropoff'].includes(c.role));
 if(!chests.length||!bot?.entity)return null;
 const p=bot.entity.position;
 const c=chests.sort((a,b)=>Math.hypot(a.x-p.x,a.y-p.y,a.z-p.z)-Math.hypot(b.x-p.x,b.y-p.y,b.z-p.z))[0];
 const d=Math.hypot(c.x-p.x,c.y-p.y,c.z-p.z);
 // The same coordinates in another world are nowhere near.
 const world=bridge.get().own?.storage.dimension,at=bot.game?.dimension;
 if(world&&at&&String(at).replace(/^minecraft:/,'').replace(/^the_/,'')!==world)return {chest:c,distance:Infinity,blocks:d};
 return {chest:c,distance:bot.blockAt?.(new Vec3(c.x,c.y,c.z))?d:Infinity,blocks:d};
}
function nearBase(bot){const n=nearest(bot);return !n||n.distance<=NEAR;}
async function ensureHome(bot,report=()=>{}){
 if(nearBase(bot))return false;
 const n=nearest(bot),cfg=tripConfig(),ctx=bridge.get(),id=ctx.bot?.id?.();
 const say=(text,kind='info')=>{try{if(id!=null)ctx.bots?.notify?.(id,`Storage: ${text}`,kind);}catch{}};
 const where=()=>`${Math.round(nearest(bot)?.blocks??0)} blocks`;
 log('info',`Storage bot is ${where()} from the storage chests; going home before storage work`);
 report({stage:'going home to the storage chests'});
 if(cfg.tripMethod!=='walk'&&cfg.homeCommand&&ctx.lib?.teleport?.homeStill){
  const interrupted=()=>{try{cancel.check();return false;}catch{return true;}};
  await ctx.lib.teleport.homeStill(bot,{homeCommand:cfg.homeCommand,rtpCommand:cfg.rtpCommand,waitMs:(Number(cfg.tripWaitSeconds)||10)*1000+15000,interrupted,say,arrived:()=>nearBase(bot)});
  cancel.check();
  // Chunks arrive after the teleport.
  for(let k=0;k<20&&!nearBase(bot);k++)await cancel.sleep(500);
 }
 if(!nearBase(bot)&&cfg.homeSpot){
  const {goals}=require('../host/pathfinder'),{navigate}=require('../host/navigation'),s=cfg.homeSpot;
  say(`walking to the home spot ${s.x}, ${s.y}, ${s.z}`);
  try{await navigate(bot,new goals.GoalNear(s.x,s.y,s.z,2),{attempts:2,description:'home spot near the storage chests'});}catch(e){if(e instanceof cancel.CancelledError)throw e;log('warn','Could not walk to the home spot',{error:e.message});}
 }
 if(!nearBase(bot))throw Error(`The bot is ${where()} from the storage chests (nearest ${n.chest.detected_name||n.chest.name||'#'+n.chest.id}) and couldn't get home${cfg.homeCommand?` with ${cfg.homeCommand}`:''}. Check the home settings on the Drop inventory page, or send it home by hand`);
 say('back at the storage chests');
 return true;
}
// 1.29.6: close to its chests and no way to them (on the roof of the storage room, in a closed hole).
// Two different chests in a row with no way: the home command brings it back in, at most once in half
// an hour, since it doesn't help when the chests themselves are walled in. No /rtp: it isn't lost.
const NO_WAY_CHESTS=2,NO_WAY_AGAIN_MS=30*60000;
const noWay=new WeakMap();
const reached=bot=>{noWay.get(bot)?.chests.clear();};
async function wayBackIn(bot,chestKey,now=Date.now()){
 let s=noWay.get(bot);if(!s)noWay.set(bot,s={chests:new Set(),last:-Infinity});
 s.chests.add(chestKey);
 const cfg=tripConfig(),ctx=bridge.get(),id=ctx.bot?.id?.();
 if(s.chests.size<NO_WAY_CHESTS||now-s.last<NO_WAY_AGAIN_MS||cfg.tripMethod==='walk'||!cfg.homeCommand||!ctx.lib?.teleport?.homeStill)return false;
 s.last=now;s.chests.clear();
 const say=(text,kind='info')=>{try{if(id!=null)ctx.bots?.notify?.(id,`Storage: ${text}`,kind);}catch{}};
 log('warn',`The storage bot finds no way to its chests from where it stands; trying ${cfg.homeCommand}`);
 const from=bot.entity.position.clone(),moved=()=>!!bot.entity&&bot.entity.position.distanceTo(from)>=8;
 const interrupted=()=>{try{cancel.check();return false;}catch{return true;}};
 await ctx.lib.teleport.homeStill(bot,{homeCommand:cfg.homeCommand,rtpCommand:null,waitMs:(Number(cfg.tripWaitSeconds)||10)*1000+15000,interrupted,say,arrived:moved});
 cancel.check();if(!moved())return false;
 for(let k=0;k<20&&!nearBase(bot);k++)await cancel.sleep(500);
 return nearBase(bot);
}
// A base's own storage: its bot belongs into the storage room. From a roof, or from outside the way in,
// it would only walk about above its chests. Base building knows the way and saves its home in there.
async function intoRoom(bot,report=()=>{}){
 const ctx=bridge.get(),go=globalThis.TorikBotShared?.building?.crew?.toRoom,id=ctx.bot?.id?.();
 if(!ctx.own||typeof go!=='function'||id==null)return false;
 const interrupted=()=>{try{cancel.check();return false;}catch{return true;}};
 let there=false;
 try{there=await go(id,{interrupted,say:stage=>report({stage})});}catch(e){log('warn','Could not get into the storage room',{error:e.message});}
 cancel.check();return there;
}
module.exports={intoRoom,wayBackIn,reached,NO_WAY_AGAIN_MS,NEAR,nearest,nearBase,ensureHome,tripConfig};
