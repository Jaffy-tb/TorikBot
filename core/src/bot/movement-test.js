const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const directions = new Set(['forward','back','left','right','jump','sneak']);
let active = null;
function busy(bot){return bot ? active?.bot === bot : active !== null;}
function stop(){if(active){active.cancelled=true;active.bot.clearControlStates();}}
function point(p){return p && {x:p.x,y:p.y,z:p.z};}
function install(bot){
  const d = bot.storagePackets = {outgoing:0, corrections:0, lastOutgoing:null,lastCorrection:null};
  const client=bot._client;
  const original=client.write;
  client.write=function(name,data,...rest){
    const result=original.call(this,name,data,...rest);
    if(['position','position_look','look','flying','move_player_pos','move_player_pos_rot','move_player_rot','move_player_status_only'].includes(name)){
      d.outgoing++; d.lastOutgoing={name,at:Date.now(),x:data?.x,y:data?.y,z:data?.z,onGround:data?.onGround};
    }
    return result;
  };
  client.on('packet',(data,meta)=>{
    if(['position','player_position','player_position_and_look'].includes(meta.name)){
      d.corrections++;d.lastCorrection={name:meta.name,at:Date.now(),x:data.x,y:data.y,z:data.z,flags:data.flags};
    }
  });
}
async function run(bot,direction){
  if(!directions.has(direction)) throw Error('Unknown movement control');
  if(active) throw Error('Movement test already running');
  if(!bot?.entity || !bot.storagePackets) throw Error('Bot must be spawned');
  const test=active={bot,cancelled:false};
  const start=bot.entity.position.clone(), packets=bot.storagePackets.outgoing, corrections=bot.storagePackets.corrections;
  try{
    bot.pathfinder.setGoal(null);bot.clearControlStates();bot.physicsEnabled=true;
    bot.setControlState(direction,true);
    for(let i=0;i<10&&!test.cancelled;i++){
      await wait(100);
      if(!bot.entity||bot._client?.ended) throw Error('Bot disconnected');   // any bot, not only the storage bot
      if(require('./connection').getBot()===bot&&bot.entity.position.y<require('../config/settings').storageMinY) throw Error('Below minimum storage elevation');
    }
  }finally{bot.clearControlStates();active=null;}
  const result={direction,start:point(start),end:point(bot.entity.position),simulatedDistance:bot.entity.position.distanceTo(start),outgoingPackets:bot.storagePackets.outgoing-packets,serverCorrections:bot.storagePackets.corrections-corrections,cancelled:test.cancelled,serverMovementConfirmed:false};
  bot.storageLastTest=result;return result;
}
module.exports={install,run,busy,stop};
