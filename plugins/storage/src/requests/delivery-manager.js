const holds=require('../storage/holds');
const registry=require('../storage/chest-registry');
const index=require('../storage/inventory-index');
const {transfer}=require('../storage/transfer');
const cancel=require('../host/cancellation');
const {log}=require('../host/logger');
const db=require('../host/database');
const label=c=>c.detected_name||c.name;
// alreadyDelivered: what this task delivered before a restart (storage 1.23.0); it carries on from there.
async function deliver({fingerprint,quantity,destinationChestId,alreadyDelivered=0},task,report=()=>{}){
 const bot=require('../host/connection').getBot();quantity=Number(quantity);
 if(!Number.isSafeInteger(quantity)||quantity<1)throw Error('Invalid quantity');
 const dest=registry.list().find(c=>c.id===Number(destinationChestId)&&c.enabled&&['bringto','destination'].includes(c.role));
 if(!dest)throw Error('Invalid delivery destination');
 const loose=()=>index.locations(fingerprint).reduce((n,i)=>n+i.count,0);
 let deposited=Math.min(quantity,Math.max(0,Math.floor(Number(alreadyDelivered)||0)));const failed=new Map();
 if(deposited>=quantity)return {deposited,destination:dest.name,message:`Delivered ${deposited}/${quantity} items to ${label(dest)} (finished before the restart)`};
 if(deposited)log('info',`Delivery #${task?.id??'?'}: carrying on after the restart, ${deposited}/${quantity} already delivered`);
 if(loose()+index.boxes(fingerprint).reduce((n,b)=>n+b.count,0)<quantity-deposited)throw Error(`Confirmed delivered ${deposited}/${quantity}; Insufficient indexed stock`);
 const update=p=>report({phase:'delivery',done:deposited,total:quantity,moved:deposited,...p});
 update({stage:'planning delivery',target:label(dest),carried:0});
 try{
  // 27 stacks or more: hand over packed shulker boxes of exactly this item as they are.
  const compact=require('../automation/compact');
  const stack=(()=>{try{return Math.max(1,JSON.parse(index.locations(fingerprint)[0]?.item_json||db.prepare('SELECT item_json FROM shulker_contents WHERE fingerprint=? LIMIT 1').get(fingerprint)?.item_json||'{}').stackSize||64);}catch{return 64;}})();
  const tried=new Set();
  while(quantity-deposited>=compact.BOX*stack){
   cancel.check();
   const b=index.boxes(fingerprint).find(x=>x.pure&&x.total<=quantity-deposited&&!tried.has(`${x.chest_id}:${x.slot}`));if(!b)break;
   tried.add(`${b.chest_id}:${b.slot}`);
   const source=registry.list().find(c=>c.id===b.chest_id);if(!source)continue;
   log('info',`Delivery #${task?.id??'?'}: a packed shulker box of ${b.total} from ${label(source)} (#${source.id}) -> ${label(dest)} (#${dest.id})`);
   let n=0;
   try{n=await transfer(bot,source,dest,b.box_fingerprint,1,p=>update({target:label(dest),...p,carried:p.carried?b.total:0}),{per:b.total});}
   catch(e){if(e instanceof cancel.CancelledError)throw e;if(e.safePreflight&&require('../host/connection').getBot()===bot&&!holds.get()){log('warn',`Skipping a packed shulker box in ${label(source)}`,{error:e.message});continue;}throw e;}
   if(n===1){deposited+=b.total;update({stage:'shulker box delivered',target:label(dest),carried:0});}
  }
  // Not enough loose: unpack boxes (their contents go back into Storage loose), then carry on.
  if(deposited<quantity&&loose()<quantity-deposited&&index.boxes(fingerprint).length){
   update({stage:'unpacking shulker boxes',target:label(dest),carried:0});
   await compact.unpackFor(bot,{boxes:()=>index.boxes(fingerprint),need:quantity-deposited-loose(),report:p=>update({target:label(dest),...p,carried:0})});
  }
  while(deposited<quantity){
   cancel.check();const ids=new Set(index.locations(fingerprint).map(i=>i.chest_id));const p=bot.entity.position;
   const sources=registry.list().filter(c=>ids.has(c.id)&&c.enabled&&c.role==='storage'&&!failed.has(c.id)).sort((a,b)=>Math.hypot(a.x-p.x,a.y-p.y,a.z-p.z)-Math.hypot(b.x-p.x,b.y-p.y,b.z-p.z));
   let n=0;
   for(const source of sources){
    cancel.check();log('info',`Delivery #${task?.id??'?'}: ${label(source)} (#${source.id}) -> ${label(dest)} (#${dest.id})`,{requested:quantity,delivered:deposited,source:{x:source.x,y:source.y,z:source.z},destination:{x:dest.x,y:dest.y,z:dest.z}});
    try{n=await transfer(bot,source,dest,fingerprint,quantity-deposited,p=>update({target:label(dest),...p}));}
    catch(e){
     if(e instanceof cancel.CancelledError)throw e;
     // Only skip a source when it failed BEFORE any cargo moved and no open
     // window, cursor, disconnect or durable hold could make a retry unsafe.
     if(e.safePreflight&&e.transferStage==='source'&&require('../host/connection').getBot()===bot&&!holds.get()){
      failed.set(source.id,e.message);log('warn',`Skipping delivery source ${label(source)} (#${source.id})`,{error:e.message});continue;
     }throw e;
    }
    if(n)break;failed.set(source.id,'No matching stock remained in the chest');
   }
   if(!n)throw Error('No accessible matching stock'+(failed.size?': '+[...failed].map(([id,error])=>`#${id}: ${error}`).join('; '):''));
   deposited+=n;update({stage:'batch delivered',target:label(dest),carried:0});
  }
 }catch(e){if(e instanceof cancel.CancelledError)throw e;throw Error(`Confirmed delivered ${deposited}/${quantity}; ${e.message}`);}
 return {deposited,destination:dest.name,message:`Delivered ${deposited}/${quantity} items to ${label(dest)}`};
}
module.exports={deliver};
