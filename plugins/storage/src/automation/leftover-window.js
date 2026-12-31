// A window nobody uses any more (1.29.14). On 2026-12-30 the server answered a chest click late, the bot
// had clicked again meanwhile, and the second window stayed open after the sort. The task queue starts
// nothing while a window is open or an item is on the cursor, so nothing was sorted for 19 minutes.
// chest-access.js no longer clicks again before the server has dealt with the first click. Whatever is
// still left open is closed here, once the bot has nothing to do and nothing moved for a while.
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const QUIET_MS=10000,OTHER_QUIET_MS=60000;
// Windows of chests and the like. Any other one (a villager, an anvil, a menu) may be another plugin's, read slowly.
const STORES=/^(minecraft:)?(generic_\dx\d|chest|container|shulker_box|hopper|dispenser|dropper|barrel)$/;
const seen=new WeakMap();   // bot -> { w, held, since }
const item=i=>i?`${i.name}x${i.count}`:'';
// Only what the bot holds counts: a Drop-Off chest changes by itself while others put things in.
const held=(bot,w)=>{const s=w?(w.slots||[]).slice(w.inventoryStart??0):(bot.inventory?.slots||[]);return s.map(item).join(',')+'|'+item((w||bot.inventory)?.selectedItem);};
const quietFor=w=>!w||STORES.test(String(w.type))?QUIET_MS:OTHER_QUIET_MS;
// Asked every 2 s while the bot runs no task: has the same window (or cursor item) been there, untouched, long enough?
function stuck(bot,now=Date.now()){
 const w=bot?.currentWindow||null;
 if(!bot||(!w&&!bot.inventory?.selectedItem)){if(bot)seen.delete(bot);return false;}
 const h=held(bot,w),s=seen.get(bot);
 if(!s||s.w!==w||s.held!==h){seen.set(bot,{w,held:h,since:now});return false;}
 return now-s.since>=quietFor(w);
}
const forget=bot=>{if(bot)seen.delete(bot);};
// A window opened by a click whose answer came late lacks the close() Mineflayer adds.
function closable(bot,w){if(w&&typeof w.close!=='function')w.close=()=>bot.closeWindow(w);return w;}
// Closes it. An item on the cursor is first put back into the bot's inventory (or the open chest when that is
// full); with no room for it anywhere the window stays open, because closing it would drop the item.
async function close(bot){
 const t=require('../storage/transfer'),w=bot.currentWindow;
 if(w){
  closable(bot,w);
  if(w.selectedItem)await t.putAwayCursor(bot,w,'in a window nobody used any more');
  if(bot.currentWindow===w)await t.closeWindow(bot,w);
 }else if(bot.inventory?.selectedItem){
  const c=bot.inventory.selectedItem,room=()=>bot.inventory.slots.slice(9,45).some(i=>!i||(i.name===c.name&&(i.stackSize||64)-i.count>=c.count));
  if(!room())throw Error(`${c.count} ${c.name} is on the cursor and the inventory is full; make room for it or reconnect the bot`);
  // No window: closing the bot's own inventory makes the server put the cursor item back into it.
  bot._client.write('close_window',{windowId:0});
  if(typeof bot._syncWindow==='function')await cancel.bounded(()=>bot._syncWindow(bot.inventory),5000,'The server did not say what is on the cursor');
  if(bot.inventory.selectedItem)throw Error(`${c.count} ${c.name} is still on the cursor; reconnect the bot to clear it`);
 }else return {message:'Nothing was left open'};
 forget(bot);
 const what=w?'a window nobody was using':'an item left on the cursor';
 log('info',`Cleared ${what}; waiting tasks can start again`);
 return {message:`Cleared ${what}`};
}
module.exports={stuck,close,closable,forget,QUIET_MS,OTHER_QUIET_MS};
