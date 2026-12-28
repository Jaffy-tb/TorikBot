// Fixes to the protocol definitions Mineflayer uses, applied once when the plugin loads
// (before any bot connects, because node-minecraft-protocol compiles and caches them on the
// first connection).
//
// 26.1 "instrument" item component (goat horns): minecraft-data describes it as
// bool + (holder | resource key), but the server sends a plain holder (varint id+1, or 0
// and an inline instrument). the owner's "seek" goat horn arrived as 3d 06 = instrument, id 5.
// Read with the bool, the rest of the packet is garbage, the whole chest-contents packet
// is dropped and no chest opens while the horn is in the bot's inventory.
const {log}=require('../host/logger');
const HOLDER=['registryEntryHolder',{baseName:'instrumentId',otherwise:{name:'data',type:'InstrumentData'}}];
function dataInstances(){
 const out=new Set();const tries=[];
 try{tries.push(require.resolve('minecraft-protocol',{paths:[require.resolve('mineflayer')]}));}catch{}
 try{tries.push(require.resolve('minecraft-protocol'));}catch{}
 for(const p of tries){try{out.add(require(require.resolve('minecraft-data',{paths:[p]})));}catch{}}
 try{out.add(require('minecraft-data'));}catch{}
 return [...out];
}
// Replace every "instrument" switch case that still uses the bool/either form.
function patchInstrument(node){
 let n=0;
 const walk=o=>{
  if(Array.isArray(o)){o.forEach(walk);return;}
  if(!o||typeof o!=='object')return;
  for(const [k,v] of Object.entries(o)){
   if(k==='instrument'&&Array.isArray(v)&&v[0]==='container'&&Array.isArray(v[1])&&v[1][0]?.name==='hasHolder'){o[k]=JSON.parse(JSON.stringify(HOLDER));n++;continue;}
   walk(v);
  }
 };
 walk(node);return n;
}
function apply(versions=['26.1']){
 let total=0;
 for(const md of dataInstances())for(const v of versions){
  try{const d=md(v);if(!d?.protocol)continue;total+=patchInstrument(d.protocol);}catch{}
 }
 if(total)log('info',`Protocol fix applied: goat horn (instrument) item data for ${versions.join(', ')} (${total} place${total===1?'':'s'})`);
 return total;
}
module.exports={apply,patchInstrument};
