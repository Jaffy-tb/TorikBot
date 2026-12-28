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
async function select(bot){
 const slots=bot.inventory?.slots;
 if(!slots||typeof bot.setQuickBarSlot!=='function')throw Error('Cannot verify safe held item: hotbar unavailable');
 const config=require('../automation/food').getSettings();
 const allowed=[];for(let q=0;q<9;q++)if(plainFood(bot,slots[36+q],config))allowed.push(q);
 const current=bot.quickBarSlot;
 const q=allowed.includes(current)?current:allowed[0]??(!slots[36+current]&&Number.isInteger(current)?current:undefined)??Array.from({length:9},(_,i)=>i).find(i=>!slots[36+i]);
 if(q===undefined)throw Error('No safe hotbar slot: put plain allowed food in the hotbar or free one slot before opening a chest');
 if(current!==q){bot.setQuickBarSlot(q);await require('../host/cancellation').sleep(100);}
 if(bot.quickBarSlot!==q|| (bot.heldItem&&!plainFood(bot,bot.heldItem,config)))throw Error('Safe held item could not be verified');
 return q;
}
function pickupSlots(bot,w){
 const slots=Array.from({length:w.inventoryEnd-w.inventoryStart},(_,i)=>w.inventoryStart+i);
 const q=bot.quickBarSlot;
 return slots.length===36&&Number.isInteger(q)&&q>=0&&q<9?slots.filter(s=>s!==w.inventoryEnd-9+q):slots;
}
module.exports={select,plainFood,pickupSlots};
