const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('events');
const look=require('../src/bot/human-look');
class V{constructor(x,y,z){Object.assign(this,{x,y,z});}offset(a,b,c){return new V(this.x+a,this.y+b,this.z+c);}}
function fakeBot(){const b=new EventEmitter();b.entity={position:new V(0.5,64,0.5),eyeHeight:1.62,yaw:0,pitch:0};b.calls=[];b.look=async(y,p)=>{b.calls.push([y,p]);b.entity.yaw=y;b.entity.pitch=p;};b.pathfinder={isMoving:()=>true};return b;}
test('glancing at a chest above tilts the head up, below tilts it down, in a few quick steps',async()=>{
 const b=fakeBot();
 await look.glance(b,new V(3.5,67.5,0.5),{pauseMs:[0,0],tickMs:0});
 assert.ok(b.entity.pitch>0.3,'looks up');assert.ok(b.calls.length>1&&b.calls.length<=4,'not an instant snap');
 const end=look.anglesTo(b,new V(3.5,67.5,0.5));assert.ok(Math.abs(b.entity.yaw-end.yaw)<1e-9);
 await look.glance(b,new V(0.5,62.5,2.5),{pauseMs:[0,0],tickMs:0});
 assert.ok(b.entity.pitch<-0.3,'looks down');
});
test('while walking the head follows the path instead of staring level, and walking direction is untouched',()=>{
 const b=fakeBot();look.install(b);
 b.emit('path_update',{path:[{x:1.5,y:64,z:0.5},{x:2.5,y:64,z:0.5},{x:3.5,y:64,z:0.5},{x:4.5,y:64,z:0.5}]});
 for(let i=0;i<20;i++)b.look(1.234,0);
 const [yaw,pitch]=b.calls.at(-1);assert.equal(yaw,1.234);assert.ok(pitch<-0.2,`looks down at the path, got ${pitch}`);
 // Path climbing up: head tilts up.
 b.emit('path_update',{path:[{x:1.5,y:65,z:0.5},{x:2.5,y:66,z:0.5},{x:3.5,y:67,z:0.5},{x:4.5,y:68,z:0.5}]});
 for(let i=0;i<20;i++)b.look(1.234,0);
 assert.ok(b.calls.at(-1)[1]>-0.1,'tilts up for stairs');
 // Not walking: looks pass through unchanged.
 b.pathfinder.isMoving=()=>false;b.look(0.5,0);assert.deepEqual(b.calls.at(-1),[0.5,0]);
});
