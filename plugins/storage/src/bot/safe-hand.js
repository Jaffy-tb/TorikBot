// Reserve the currently selected hotbar slot for ordinary food or an empty hand.
// Never activate an item to test whether a plugin has attached a right-click action.
const {choices}=require('../automation/food-policy');
function plainFood(bot,item,config){
 if(!item||!choices([item],bot.registry?.foodsByName||{},config).length)return false;
 if(item.nbt||item.customName||item.customLore?.length||item.removedComponents?.length)return false;
 const allowed=new Set(['food','consumable','max_stack_size','use_remainder','use_cooldown']);
 const keys=[...(item.components||[]).map(c=>c.type),...(item.componentMap instanceof Map?[...item.componentMap.keys()]:[])];
 return keys.every(k=>allowed.has(String(k).replace(/^minecraft:/,'')));
}
// Storage 1.28.2: a hotbar full of other items used to block every chest, the Food chest too.
// (Fast mode's shift-clicks fill the empty hand slot, and ensureHandFood waits while a batch's
// transfer is open.) One number-key swap in the bot's own inventory fixes that: plain food from the rest of the
// inventory into the hotbar, else one hotbar stack into an empty slot. Nothing goes on the
// cursor and nothing leaves the bot, so an open transfer's counts stay right. Returns the hotbar slot that is safe now, or undefined.
const TOOL=/_(pickaxe|axe|shovel|hoe|sword|spear)$|^(shears|bow|crossbow|trident|mace|totem_of_undying)$/;
async function makeRoom(bot,config){
 const slots=bot.inventory.slots,main=Array.from({length:27},(_,i)=>9+i);
 if(bot.currentWindow||bot.inventory.selectedItem||typeof bot.clickWindow!=='function')return undefined;
 const from=main.find(s=>plainFood(bot,slots[s],config))??main.find(s=>!slots[s]);
 if(from===undefined)return undefined;
 const hot=Array.from({length:9},(_,i)=>i),current=bot.quickBarSlot;
 const q=[current,...hot].find(i=>slots[36+i]&&!TOOL.test(slots[36+i].name))??current;
 const cancel=require('../host/cancellation');
 try{await cancel.bounded(()=>bot.clickWindow(from,q,2),5000,'Freeing a hotbar slot timed out');}
 catch(e){if(e instanceof cancel.CancelledError)throw e;require('../host/logger').log('warn','Could not free a hotbar slot',{error:e.message});}
 await cancel.sleep(require('../config/speed').delay('verify',300,150));
 const now=bot.inventory.slots[36+q];
 if(now&&!plainFood(bot,now,config))return undefined;
 require('../host/logger').log('info',now?`Moved ${now.name} to the hotbar to hold while opening chests`:'The hotbar was full: moved one stack out of it to open chests with an empty hand');
 return q;
}
async function select(bot){
 const slots=bot.inventory?.slots;
 if(!slots||typeof bot.setQuickBarSlot!=='function')throw Error('Cannot verify safe held item: hotbar unavailable');
 const config=require('../automation/food').getSettings();
 const allowed=[];for(let q=0;q<9;q++)if(plainFood(bot,slots[36+q],config))allowed.push(q);
 const current=bot.quickBarSlot;
 let q=allowed.includes(current)?current:allowed[0]??(!slots[36+current]&&Number.isInteger(current)?current:undefined)??Array.from({length:9},(_,i)=>i).find(i=>!slots[36+i]);
 if(q===undefined)q=await makeRoom(bot,config);
 if(q===undefined)throw Object.assign(Error('No safe hotbar slot: put plain allowed food in the hotbar or free one slot before opening a chest'),{code:'NO_SAFE_HAND'});
 if(bot.quickBarSlot!==q){bot.setQuickBarSlot(q);await require('../host/cancellation').sleep(100);}
 if(bot.quickBarSlot!==q|| (bot.heldItem&&!plainFood(bot,bot.heldItem,config)))throw Error('Safe held item could not be verified');
 return q;
}
// The slots a pickup may use: all but the one in the hand. Storage 1.28.3: once something other
// than food sits in the hand (shift-clicks fill an empty hand slot first) and the bot has no plain
// food at all, one empty slot is left out too. With all 36 slots full and no food it couldn't
// open any chest, not even to put the items away.
function pickupSlots(bot,w){
 const slots=Array.from({length:w.inventoryEnd-w.inventoryStart},(_,i)=>w.inventoryStart+i);
 const q=bot.quickBarSlot;
 if(slots.length!==36||!Number.isInteger(q)||q<0||q>8)return slots;
 const hand=w.inventoryEnd-9+q,usable=slots.filter(s=>s!==hand);
 if(!w.slots?.[hand])return usable;
 const config=require('../automation/food').getSettings();
 if(slots.some(s=>plainFood(bot,w.slots[s],config)))return usable;
 const spare=usable.filter(s=>!w.slots[s]).at(-1);
 return spare===undefined?usable:usable.filter(s=>s!==spare);
}
module.exports={select,plainFood,pickupSlots};
