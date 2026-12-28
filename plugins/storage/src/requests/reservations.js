// Quantity of an exact item variant already promised to queued/running deliveries.
// (Moved out of the core queue in the plugin split.)
function reservedDeliveryQuantity(fingerprint){
 let total=0;
 for(const t of require('../host/tasks').active('deliver')){
  try{const p=JSON.parse(t.payload);if(p.fingerprint!==fingerprint)continue;const progress=t.status==='running'?JSON.parse(t.progress||'{}'):{};
   // A delivery resumed after a restart already handed over alreadyDelivered.
   const before=Number(p.alreadyDelivered)||0;
   const accounted=progress.phase==='delivery'?Math.max(before,Number(progress.done)||0)+(Number(progress.carried)||0):before;
   total+=Math.max(0,Number(p.quantity)-accounted);
  }catch{}
 }return total;
}
module.exports={reservedDeliveryQuantity};
