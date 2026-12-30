const { log } = require('../utils/logger');
const cancellation=require('../tasks/cancellation');
const wait = ms => new Promise(r => setTimeout(r, ms));
const {storageMinY} = require('../config/settings');
async function ready(bot) {
  for(let i=0;i<20;i++) {
    cancellation.navigationCheck();
    if(require('./connection').getBot()!==bot || !bot.entity) throw Error('Bot disconnected');
    if(bot.torikParked) { await heldBack(bot); i = 0; }   // rc.157: in the server's waiting world
    if(!bot.entity) throw Error('Bot disconnected');
    const p=bot.entity.position;
    const floor=bot.blockAt(p.offset(0,-0.1,0));
    if(p.y >= storageMinY && floor && bot.entity.onGround && Math.abs(bot.entity.velocity?.y || 0)<0.1) return;
    await cancellation.sleep(250);
  }
  const state=require('./connection').getState();
  log('warn','Movement readiness failed', {position:state.position,...state.movement});
  throw Error(`Bot not grounded on loaded terrain at Y >= ${storageMinY}; check position diagnostics or teleport to solid floor`);
}
// A plugin can hold a bot (bot.torikHold, a promise: combat 1.7.0 while it hides at spawn
// from a trace). Walking waits for it instead of failing (rc.61); cancelling still works.
async function heldBack(bot) {
  while (bot.torikHold) {
    cancellation.navigationCheck();
    cancellation.activity?.(require('./waiting-world').why(bot));
    await Promise.race([bot.torikHold, new Promise(r => setTimeout(r, 1000))]);
  }
}
async function navigate(bot, goal, {attempts=3,description,accept}={}) {
  await heldBack(bot);
  await ready(bot);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await heldBack(bot);
    cancellation.navigationCheck();
    if (require('./connection').getBot() !== bot || !bot.entity) throw new Error('Bot disconnected');
    let timer, monitor, last = bot.entity.position.clone(), changed = Date.now();
    let lastPathLog=0; const onPath = result => { if(Date.now()-lastPathLog>2000 || result.status==='noPath'){lastPathLog=Date.now();log('info','Pathfinder result',{status:result.status,steps:result.path?.length,attempt});} };
    bot.on('path_update', onPath);
    try {
      bot.physicsEnabled = true;
      bot.pathfinder.setGoal(null);
      bot.clearControlStates();
      cancellation.activity('Walking (attempt '+attempt+'/'+attempts+')',{navigationTarget:description||goal.constructor.name});
      log('info', 'Walking toward goal', { goal: description || `${goal.constructor.name} ${goal.x??""},${goal.y??""},${goal.z??""}`, attempt, position: last.toString() });
      await Promise.race([bot.pathfinder.goto(goal), new Promise((resolve, reject) => {
        let deadline = Date.now() + 45000;
        monitor = setInterval(() => {
          try{cancellation.navigationCheck();}catch(e){return reject(e);}
          if (require('./connection').getBot() !== bot || !bot.entity) return reject(new Error('Disconnected'));
          // Held (combat: hiding from a trace): the walk waits, so the clocks wait too (rc.61).
          if (bot.torikHold) { deadline = Date.now() + 45000; changed = Date.now(); last = bot.entity.position.clone(); return; }
          if (Date.now() > deadline) return reject(new Error('Navigation timed out'));
          const p = bot.entity.position;
          if(p.y < storageMinY) return reject(new Error(`Bot descended below Y ${storageMinY}`));
          if (accept?.() && bot.entity.onGround) { resolve(); return; }
          if (p.distanceTo(last) > 0.3) { last = p.clone(); changed = Date.now(); }
          if (Date.now() - changed > 8000) reject(new Error('No physical movement for 8 seconds'));
        }, 1000);
      })]);
      cancellation.navigationCheck();
      if (bot.entity.position.y < storageMinY) throw Error(`Bot descended below Y ${storageMinY}`);
      if (!accept?.() && !goal.isEnd(bot.entity.position.floored())) throw new Error('Pathfinder ended outside goal');
      bot.pathfinder.setGoal(null); bot.clearControlStates();
      return;
    } catch (err) {
      bot.pathfinder.setGoal(null);
      bot.clearControlStates();
      log('warn', 'Walking attempt failed', { attempt, error: err.message, position: bot.entity?.position?.toString() });
      if (err instanceof cancellation.CancelledError || require('./connection').getBot() !== bot) throw err;
      if (bot.entity.position.y >= storageMinY && bot.entity.onGround && accept?.()) return;
      if (attempt === attempts) throw err;
      // Replan without blind movement that could walk off a ledge.
      await cancellation.sleep(500);
    } finally { clearTimeout(timer); clearInterval(monitor); bot.removeListener('path_update', onPath); }
  }
}
module.exports = { navigate, ready, heldBack };
