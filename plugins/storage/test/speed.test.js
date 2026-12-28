require('./helpers/host');const {test}=require('node:test');const assert=require('node:assert/strict');
const speed=require('../src/config/speed');
test('normal speed keeps player-like pacing; fast shortens clicks and waits and allows parkour',()=>{
 try{
  speed.useMode('normal');let p=speed.profile();assert.equal(p.glance,true);assert.equal(p.clickDelayMs,350);assert.equal(p.parkour,false);
  const bot={pathfinder:{movements:{allowParkour:false,allowSprinting:false}}};speed.applyMovement(bot);assert.equal(bot.pathfinder.movements.allowParkour,false);
  speed.useMode('fast');p=speed.profile();assert.equal(p.glance,false);assert.ok(p.clickDelayMs<=120);assert.ok(p.batchWaitMs<=1500);assert.ok(p.scanDelayMs<=400);
  speed.applyMovement(bot);assert.equal(bot.pathfinder.movements.allowParkour,true);assert.equal(bot.pathfinder.movements.allowSprinting,true);
  assert.throws(()=>speed.setMode('warp'),/normal or fast/);
 }finally{speed.useMode(null);}
});
