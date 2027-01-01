// 1.29.16: chests that didn't open a moment ago (something stands on the lid, or the server has them locked). For a few
// minutes everything else goes first. On 2026-12-30 a crew's nearest Drop-Off chest had a block of the floor above on
// its lid: every bot tried that one again and again, and none of the other five.
const REST_MS=5*60000;
const key=c=>`${c.x},${c.y},${c.z}`,shut=new Map();
function note(c,why='',ms=REST_MS){if(c&&Number.isFinite(c.x))shut.set(key(c),{until:Date.now()+ms,why:String(why||'')});}
function fine(c){if(c)shut.delete(key(c));}
function resting(c){const r=c&&shut.get(key(c));if(!r)return null;if(r.until<=Date.now()){shut.delete(key(c));return null;}return r;}
// What keeps a chest shut: a whole block on top of either half. Glass, slabs, stairs and other chests don't.
const OPENS=/(^|_)(glass|leaves|glowstone|sea_lantern|ice|beacon|observer|redstone_block|piston|slab|stairs|chest|barrier|spawner)$/;
function lid(blockAt,halves){
 for(const h of halves){const p=h.position,b=blockAt(p.offset(0,1,0));if(!b||!/chest$/.test(h.name)||OPENS.test(b.name)&&b.getProperties?.()?.type!=='double')continue;
  const s=b.shapes;if(Array.isArray(s)?s.length===1&&s[0].join()==='0,0,0,1,1,1':b.boundingBox==='block')return b;}
 return null;
}
module.exports={note,fine,resting,lid,REST_MS,_shut:shut};
