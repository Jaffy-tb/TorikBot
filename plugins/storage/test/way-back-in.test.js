// A storage bot that stands where no way leads to its chests (on the roof) goes home by itself (1.29.6).
require('./helpers/host');
const {test,beforeEach}=require('node:test');const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const stub=(name,exports)=>{const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};};
let calls,lands,config;
stub('../src/host/database',{prepare:()=>({get:()=>({value:JSON.stringify(config)})})});
stub('../src/host/logger',{log(){}});
stub('../src/host/cancellation',{check(){},sleep:async()=>{},CancelledError:class extends Error{}});
stub('../src/host/bridge',{shared:()=>({}),get:()=>({bot:{id:()=>1},bots:{notify(){}},lib:{teleport:{homeStill:async(bot,o)=>{calls.push(o);if(lands)bot.entity.position=lands;return !!lands;}}}})});
stub('../src/storage/chest-registry',{list:()=>[{id:1,x:0,y:64,z:0,enabled:1,role:'storage'}]});
const home=require('../src/bot/go-home');
let bot;
beforeEach(()=>{calls=[];lands=new Vec3(40,64,0);config={homeCommand:'/home'};bot={entity:{position:new Vec3(0,70,0)},blockAt:()=>({name:'chest'})};});

test('one chest without a way is no reason to leave; the second one is',async()=>{
 assert.equal(await home.wayBackIn(bot,'a',0),false);assert.equal(await home.wayBackIn(bot,'a',0),false);assert.equal(calls.length,0);
 assert.equal(await home.wayBackIn(bot,'b',0),true);assert.equal(calls.length,1);
 assert.equal(calls[0].homeCommand,'/home');assert.equal(calls[0].rtpCommand,null,'never /rtp');
});
test('a chest it could open in between starts the count again',async()=>{
 await home.wayBackIn(bot,'a',0);home.reached(bot);assert.equal(await home.wayBackIn(bot,'b',0),false);assert.equal(calls.length,0);
});
test('when home does not help it tries again only after half an hour',async()=>{
 const go=async t=>{await home.wayBackIn(bot,'a',t);return home.wayBackIn(bot,'b',t);};
 await go(0);await go(60000);assert.equal(calls.length,1);
 bot.entity.position=new Vec3(0,70,0);await go(home.NO_WAY_AGAIN_MS+1);assert.equal(calls.length,2);
});
test('a home command that does nothing, or none at all, leaves the error as it is',async()=>{
 lands=null;await home.wayBackIn(bot,'a',0);assert.equal(await home.wayBackIn(bot,'b',0),false);assert.equal(calls.length,1);
 config={homeCommand:'/home',tripMethod:'walk'};const other={...bot};await home.wayBackIn(other,'a',0);assert.equal(await home.wayBackIn(other,'b',0),false);assert.equal(calls.length,1);
});
