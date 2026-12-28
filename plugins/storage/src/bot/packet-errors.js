// Node-minecraft-protocol silently DROPS a packet it can only partly decode (a
// "PartialReadError" is printed to the container's console, nothing else). A chest's
// contents packet (window_items, which also carries the bot's own 36 inventory slots)
// that fails this way makes the chest look open in game but never in the bot.
// Record those failures so the bot can say what could not be read.
const {log}=require('../host/logger');
const recentByBot=new WeakMap(),lastLog=new WeakMap();
function install(bot){
 const c=bot?._client,d=c?.deserializer;if(!d||d.__torikWatched||typeof d.parsePacketBuffer!=='function')return;
 d.__torikWatched=true;const orig=d.parsePacketBuffer.bind(d);
 d.parsePacketBuffer=buf=>{
  try{return orig(buf);}
  catch(e){
   if(e?.partialReadError||/read error|partial/i.test(String(e?.message))){
    const entry={at:Date.now(),message:String(e.message||e).replace(/\s+/g,' ').slice(0,400),bytes:buf?.length,head:buf?.toString?.('hex').slice(0,12),hex:buf?.toString?.('hex').slice(0,1200)};
    const list=(recentByBot.get(bot)||[]).filter(x=>Date.now()-x.at<60000);list.push(entry);recentByBot.set(bot,list.slice(-10));
    if(Date.now()-(lastLog.get(bot)||0)>30000){lastLog.set(bot,Date.now());log('warn',`The bot received a packet it could not decode, and dropped it: ${entry.message}. First bytes: ${entry.hex.slice(0,600)}`,{bytes:entry.bytes,version:bot.version});}
   }
   throw e;
  }
 };
}
function recent(bot,ms=15000){return (recentByBot.get(bot)||[]).filter(x=>Date.now()-x.at<ms);}
module.exports={install,recent};
