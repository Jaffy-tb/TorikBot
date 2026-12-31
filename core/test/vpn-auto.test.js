const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('events');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
process.env.TORIKBOT_VPNS='nl,us,de';process.env.VPN_STUCK_SECONDS='15';
stub('../src/utils/logger',{log(){}});
stub('../src/config/settings',{host:'127.0.0.1',port:25565,version:'auto',authFolder:'/tmp/x',storageMinY:0});
const created=[];
stub('mineflayer',{createBot(opts){const b=new EventEmitter();b.opts=opts;b.loadPlugin=()=>{};b.end=r=>{setImmediate(()=>b.emit('end',r));};b.quit=b.end;created.push(b);return b;}});
stub('mineflayer-pathfinder',{pathfinder:{},Movements:function(){return {exclusionAreasStep:[]};},goals:{}});
stub('../src/bot/movement-test',{install(){},busy:()=>false});
stub('../src/bot/auto-login',{ACCOUNT_LIMIT:/too many accounts/i,install:()=>null,redactor:()=>t=>t});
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
test('what the server offers for download goes through the VPN this connection uses, and directly only without one',async(t)=>{
 vpn._inUse.clear();vpn._failures.clear();created.length=0;
 const {createSession}=require('../src/bot/session'),asked=[];
 const http=require('node:http'),proxies=[];
 t.after(()=>proxies.forEach(p=>p.close()));
 for(const name of ['nl','us','de']){const p=http.createServer().on('connect',(req,c)=>{asked.push(`${name} ${req.url}`);c.end('HTTP/1.1 503 no\r\n\r\n');});await new Promise(r=>p.listen(0,'127.0.0.1',r));proxies.push(p);process.env[`TORIKBOT_VPN_HOST_${name.toUpperCase()}`]='127.0.0.1';p.vpn=name;}
 const real=http.request;t.mock.method(http,'request',o=>real({...o,port:proxies.find(p=>p.vpn===used).address().port}));let used;
 t.mock.method(globalThis,'fetch',async()=>{throw new Error('direct');});
 const a=createSession({id:8,name:'A',username:'A',auth:'offline',vpn:'auto'});a.start();used=a.getState().vpnActive;
 await assert.rejects(created[0].torikFetch('http://packs.example/p.zip'),/refused the connection/);
 assert.deepEqual(asked,[`${used} packs.example:80`]);
 const b=createSession({id:9,name:'B',username:'B',auth:'offline',vpn:null});b.start();
 await assert.rejects(created[1].torikFetch('http://packs.example/p.zip'),/direct/);
 a.stop();b.stop();
});
// rc.161: 9 losses in 15 minutes, and the same VPN after each.
const losses=require('../src/bot/losses');
async function drops(t,how,{others=0,times=3,id=20}={}){
 vpn._inUse.clear();vpn._failures.clear();losses._reset();created.length=0;t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:1e12});
 const {createSession}=require('../src/bot/session'),s=createSession({id,name:'L',username:'L',auth:'offline',vpn:'auto'}),used=[];
 t.mock.method(Math,'random',()=>0);s.start();
 for(let i=0;i<times;i++){const b=created.at(-1);used.push(s.getState().vpnActive);b.entity=null;b.pathfinder={setMovements(){},setGoal(){}};b.clearControlStates=()=>{};b.emit('login');b.emit('spawn');t.mock.timers.tick(60000);
  how(b);b.emit('end',b.why||'socketClosed');for(let o=1;o<=others;o++)losses.lost(100+o,'other',false);t.mock.timers.tick(15000);}
 const last=s.getState();s.stop();t.mock.timers.reset();return {used,next:last.vpnActive,cooling:!!vpn._failures.size,last};
}
test('three losses in a few minutes: another VPN; also when the server only says "Timed out"',async t=>{
 for(const how of [()=>{},b=>b.emit('error',new Error('read ECONNRESET')),b=>b.emit('kicked','"Timed out"',true),b=>b.emit('kicked','"An internal error occurred in your connection."',true),b=>{b.emit('error',new Error('client timed out after 30000 milliseconds'));b.why='keepAliveError';}]){const r=await drops(t,how);assert.equal(new Set(r.used).size,1);assert.ok(r.next);assert.notEqual(r.next,r.used[0]);}
 const two=await drops(t,()=>{},{times:2});assert.equal(two.next,two.used[0]);
});
test('what the server says, what TorikBot ends itself and what hits everybody is not the VPN',async t=>{
 for(const how of [b=>b.emit('kicked','"Server is restarting"',true),b=>b.emit('kicked','"You are already connected to this proxy!"',true),b=>b.emit('kicked','"Login timed out"',true),b=>{b.why='Cancelled with unresolved inventory window';}]){const r=await drops(t,how,{times:4});assert.equal(r.cooling,false);assert.equal(r.next,r.used[0]);}
 const all=await drops(t,()=>{},{others:2,times:4});assert.equal(all.cooling,false);
});
test('the account limit is still a stop',async t=>{
 const r=await drops(t,b=>b.emit('kicked','"Too many accounts registered from your IP"',true),{times:1});assert.equal(r.last.enabled,false);assert.equal(created.length,1);assert.equal(r.cooling,false);
});
