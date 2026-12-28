const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('events');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
process.env.TORIKBOT_VPNS='nl,us,de';process.env.VPN_STUCK_SECONDS='15';
stub('../src/utils/logger',{log(){}});
stub('../src/config/settings',{host:'127.0.0.1',port:25565,version:'auto',authFolder:'/tmp/x',storageMinY:0});
const created=[];
stub('mineflayer',{createBot(opts){const b=new EventEmitter();b.opts=opts;b.loadPlugin=()=>{};b.end=r=>{setImmediate(()=>b.emit('end',r));};b.quit=b.end;created.push(b);return b;}});
stub('mineflayer-pathfinder',{pathfinder:{},Movements:function(){return {exclusionAreasStep:[]};},goals:{}});
stub('../src/bot/movement-test',{install(){},busy:()=>false});
stub('../src/bot/auto-login',{install:()=>null,redactor:()=>t=>t});
const vpn=require('../src/bot/vpn');
test('auto pick prefers the VPN fewest bots use and skips ones that failed for this bot',()=>{
 vpn._inUse.clear();vpn._failures.clear();
 vpn.use(1,'nl');vpn.use(2,'us');
 assert.equal(vpn.pick(3,{random:()=>0}).name,'de');
 vpn.markFailed(3,'de');assert.equal(vpn.pick(3,{random:()=>0}).name,'nl');
 vpn.markFailed(3,'nl',1000);vpn.markFailed(3,'us',2000);assert.equal(vpn.pick(3).name,'nl');
 // All failed: the one whose cooldown ends first.
 vpn._failures.clear();vpn.markFailed(3,'nl',5000);vpn.markFailed(3,'us',1000);vpn.markFailed(3,'de',9000);assert.equal(vpn.pick(3).name,'us');
});
test('a bot stuck on "logged in" drops the connection and comes back through another VPN',async(t)=>{
 vpn._inUse.clear();vpn._failures.clear();
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const {createSession}=require('../src/bot/session');
 const s=createSession({id:7,name:'Alt',username:'Alt',auth:'offline',vpn:'auto'});
 s.start();assert.equal(created.length,1);const first=s.getState().vpnActive;assert.ok(first);
 created[0].emit('login');assert.equal(s.getState().status,'logged_in');
 t.mock.timers.tick(15000);
 await new Promise(r=>setImmediate(r));
 assert.ok(vpn.cooling(7,first));assert.equal(s.getState().status,'offline');
 t.mock.timers.tick(3000);
 assert.equal(created.length,2);assert.notEqual(s.getState().vpnActive,first);
 // Spawning in time clears the stuck check.
 created[1].emit('login');created[1].entity=null;created[1].emit('spawn');t.mock.timers.tick(20000);await new Promise(r=>setImmediate(r));assert.equal(created.length,2);
 s.stop();
});
