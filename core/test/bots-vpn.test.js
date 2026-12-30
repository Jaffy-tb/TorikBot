const {test,after}=require('node:test');const assert=require('node:assert/strict');const http=require('node:http');const net=require('node:net');const {DatabaseSync}=require('node:sqlite');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const d=new DatabaseSync(':memory:');d.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
stub('../src/database/database',{prepare:s=>d.prepare(s),exec:s=>d.exec(s)});stub('../src/utils/logger',{log(){}});
stub('../src/config/settings',{username:'Torik',auth:'offline',autoStart:false,host:'127.0.0.1',port:25565,version:'auto',authFolder:'/tmp/torik-auth-test',storageMinY:-64});
process.env.TORIKBOT_VPNS='nl,us';process.env.TORIKBOT_VPN_HOST_NL='127.0.0.1';
const vpn=require('../src/bot/vpn');const bots=require('../src/bot/bots');
const servers=[];after(()=>servers.forEach(s=>s.close()));

test('VPN list comes from TORIKBOT_VPNS, with gluetun-<name> hosts by default',()=>{
 assert.deepEqual(vpn.list().map(v=>[v.name,v.host,v.port]),[['nl','127.0.0.1',8888],['us','gluetun-us',8888]]);
 assert.equal(vpn.find('nope'),null);
});
test('tunnel goes through an HTTP CONNECT proxy and carries bytes both ways',async()=>{
 const echo=net.createServer(s=>s.pipe(s));await new Promise(r=>echo.listen(0,'127.0.0.1',r));servers.push(echo);
 const seen=[];const proxy=http.createServer();proxy.on('connect',(req,client)=>{seen.push(req.url);const [h,p]=req.url.split(':');const up=net.connect(Number(p),h,()=>{client.write('HTTP/1.1 200 OK\r\n\r\n');up.pipe(client);client.pipe(up);});});
 await new Promise(r=>proxy.listen(0,'127.0.0.1',r));servers.push(proxy);
 const route={name:'t',host:'127.0.0.1',port:proxy.address().port};
 const socket=await vpn.tunnel(route,'127.0.0.1',echo.address().port);
 const reply=await new Promise(r=>{socket.once('data',b=>r(String(b)));socket.write('ping');});socket.destroy();
 assert.equal(reply,'ping');assert.deepEqual(seen,[`127.0.0.1:${echo.address().port}`]);
});
test('a stopped VPN gives a clear error',async()=>{
 const closed=net.createServer();await new Promise(r=>closed.listen(0,'127.0.0.1',r));const port=closed.address().port;closed.close();
 await assert.rejects(vpn.tunnel({name:'x',host:'127.0.0.1',port},'example.com',25565),/starting or its proxy is off/);
 await assert.rejects(vpn.tunnel({name:'x',host:'gluetun-missing.invalid',port:8888},'example.com',25565),/not running/);
});
test('the first bot comes from .env and is the storage bot',()=>{
 const list=bots.list();assert.equal(list.length,1);assert.equal(list[0].username,'Torik');assert.equal(list[0].storageBot,true);
});
test('bots can be added with a VPN, validated, and made the storage bot unless vetoed',()=>{
 bots.add({name:'Alt 1',username:'AltOne',auth:'offline',vpn:'nl'});
 assert.throws(()=>bots.add({name:'Alt 1',username:'x'}),/already exists/);
 assert.throws(()=>bots.add({name:'Alt 2',username:'x',vpn:'nope'}),/not set up/);
 assert.throws(()=>bots.add({name:'Alt 3',username:'x',auth:'cracked'}),/Login type/);
 const alt=bots.list().find(b=>b.name==='Alt 1');assert.equal(alt.vpn,'nl');assert.equal(alt.storageBot,false);
 let blocked='Items mid-transfer';bots.addStorageBotVeto(()=>blocked);
 assert.throws(()=>bots.setStorageBot(alt.id),/mid-transfer/);
 blocked=null;bots.setStorageBot(alt.id);assert.equal(bots.storageBotId(),alt.id);
 bots.update(alt.id,{vpn:null});assert.equal(bots.get(alt.id).account.vpn,null);
 bots.remove(alt.id);assert.equal(bots.list().length,1);assert.equal(bots.list()[0].storageBot,true,'storage falls back to the remaining bot');
});
test('a bot whose VPN is missing refuses to connect with a helpful message',()=>{
 const s=bots.add({name:'Ghost',username:'Ghost',auth:'offline',vpn:'us'});
 process.env.TORIKBOT_VPNS='nl';s.start();
 assert.equal(s.getState().status,'needs_configuration');assert.match(s.getState().error,/VPN "us" is not set up/);
 s.stop();process.env.TORIKBOT_VPNS='nl,us';
});
test('login passwords are stored but never listed',()=>{
 const s=bots.add({name:'Cracked',username:'Cracked',auth:'offline',loginPassword:'hunter2',loginCommand:'/login {password}'});
 const listed=bots.list().find(b=>b.id===s.id);assert.equal(listed.hasLoginPassword,true);assert.ok(!JSON.stringify(bots.list()).includes('hunter2'));
 assert.equal(s.account.loginPassword,'hunter2','the session still has it for logging in');
 bots.update(s.id,{loginButton:'Sign in'});assert.equal(s.account.loginPassword,'hunter2','other edits keep the password');
 bots.update(s.id,{loginPassword:''});assert.equal(bots.list().find(b=>b.id===s.id).hasLoginPassword,false);
 assert.throws(()=>bots.update(s.id,{loginCommand:'/login'}),/\{password\}/);
 bots.remove(s.id);
});
test('plugins can give bots extra roles',()=>{
 let fishing=new Set();let changed=0;bots.events.on('roles-changed',()=>changed++);
 const off=bots.addRoleProvider(b=>fishing.has(b.id)?'fishing':null);
 bots.addRoleProvider(()=>{throw new Error('broken provider is ignored');});
 const id=bots.list()[0].id;
 assert.deepEqual(bots.list()[0].roles,['storage']);
 fishing.add(id);bots.rolesChanged();
 assert.deepEqual(bots.list()[0].roles,['storage','fishing']);assert.equal(changed,1);
 off();assert.deepEqual(bots.list()[0].roles,['storage']);
});
test('stagger gaps: none before the first bot, inside the range, scaled to fit a time limit',()=>{
 bots.setStaggerRange({min:2,max:4});
 const g=bots.gaps(5);assert.equal(g[0],0);assert.ok(g.slice(1).every(x=>x>=2000&&x<=4000));
 const capped=bots.gaps(5,4000);assert.ok(Math.abs(capped.reduce((a,b)=>a+b,0)-4000)<1||capped.reduce((a,b)=>a+b,0)<=4000);
 assert.throws(()=>bots.setStaggerRange({min:5,max:1}));
 assert.deepEqual(bots.staggerRange(),{min:2,max:4});
});
test('stopAll staggered leaves one bot at a time',async()=>{
 bots.setStaggerRange({min:0.1,max:0.1});
 const order=[];const fake=id=>({id,account:{name:'b'+id},getBot:()=>({}),stop(){order.push([id,Date.now()]);}});
 const started=Date.now();
 const sessionsMap=[...Array(3)].map((_,i)=>fake(100+i));
 await bots.__stopAllFor(sessionsMap,{staggered:true});
 assert.equal(order.length,3);
 assert.ok(order[2][1]-started>=180,'about 0.1s between each');
});
test('bots in water leave first, and swim up while they wait',async()=>{
 bots.setStaggerRange({min:0.7,max:0.7});
 const order=[],keys=[];const fake=(id,entity)=>({id,account:{name:'b'+id},getBot:()=>({entity,setControlState:(k,on)=>keys.push([id,k,on])}),stop(){order.push(id);}});
 await bots.__stopAllFor([fake(1,{}),fake(2,{isInWater:true}),fake(3,{}),fake(4,{isInWater:true})],{staggered:true});
 assert.deepEqual(order.slice(0,2).sort(),[2,4]);assert.equal(order.length,4);
 assert.ok(keys.length>=3&&keys.every(([id,k,on])=>[2,4].includes(id)&&k==='jump'&&on===true),JSON.stringify(keys));
});
test('the Log in switch saves autoStart and starts or stops the bot',async()=>{
 const s=bots.add({name:'Switchy',username:'Switchy',auth:'offline',autoStart:false});
 const calls=[];const realStart=s.start,realStop=s.stop;s.start=()=>calls.push('start');s.stop=()=>calls.push('stop');
 bots.setLogin(s.id,true);assert.equal(bots.get(s.id).account.autoStart,true);assert.deepEqual(calls,['start']);
 bots.setLogin(s.id,false);assert.equal(bots.get(s.id).account.autoStart,false);assert.deepEqual(calls,['start','stop']);
 await bots.setLoginMany([s.id],false);assert.equal(bots.get(s.id).account.autoStart,false);
 s.start=realStart;s.stop=realStop;bots.remove(s.id);
});
