const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('node:events');const {DatabaseSync}=require('node:sqlite');
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const d=new DatabaseSync(':memory:');d.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
stub('../src/database/database',{prepare:s=>d.prepare(s),exec:s=>d.exec(s)});stub('../src/utils/logger',{log(){}});
stub('../src/config/settings',{username:'',auth:'offline',autoStart:false,host:'127.0.0.1',port:25565,version:'auto',authFolder:'/tmp/x',storageMinY:-64});
const made=[];
stub('mineflayer',{createBot(){const b=new EventEmitter();b.sent=[];b.chat=t=>b.sent.push(t);b.loadPlugin=()=>{};b.end=r=>{b.ended=r;setImmediate(()=>b.emit('end',r));};b.quit=b.end;b.clearControlStates=()=>{};made.push(b);return b;}});
stub('../src/bot/movement-test',{install(){},busy(){return false},stop(){}});stub('mineflayer-pathfinder',{pathfinder(){},Movements:class{constructor(){this.exclusionAreasStep=[];}},goals:{}});
process.env.TORIKBOT_VPNS='';
const bots=require('../src/bot/bots');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
test('defaults: password never returned; validation',()=>{
 assert.throws(()=>bots.generateAccount({}),/default password/);
 assert.throws(()=>bots.setNewAccountDefaults({password:'has space'}),/spaces/);
 const r=bots.setNewAccountDefaults({password:'Hunter22'});assert.equal(r.hasPassword,true);assert.ok(!JSON.stringify(r).includes('Hunter22'));
});
test('generated account registers, reconnects, then logs in',async()=>{
 const s=bots.generateAccount({});const pub=bots.list().find(b=>b.id===s.id);
 assert.equal(pub.needsRegister,true);assert.equal(pub.auth,'offline');assert.ok(!JSON.stringify(bots.list()).includes('Hunter22'));
 s.start();const b1=made.at(-1);b1.emit('login');await wait(3200);assert.deepEqual(b1.sent,['/register Hunter22 Hunter22']);
 b1.emit('messagestr','Successfully registered!');await wait(1600);assert.ok(b1.ended);
 assert.equal(d.prepare('SELECT needs_register n FROM bots WHERE id=?').get(s.id).n,0);
 await wait(5200);const b2=made.at(-1);assert.notEqual(b2,b1);b2.emit('login');await wait(3200);assert.deepEqual(b2.sent,['/login Hunter22']);
 s.stop();
});
test('account limit kick: shows the server text, stops, no reconnect',async()=>{
 const s=bots.generateAccount({password:'Other9pw'});s.start();const b=made.at(-1);const n=made.length;b.emit('login');
 b.emit('kicked',JSON.stringify({text:'Too many accounts registered from your IP!'}));
 await wait(200);const st=s.getState();assert.equal(st.enabled,false);assert.match(st.error,/Too many accounts registered from your IP/);
 assert.equal(s.account.autoStart,false);assert.ok(s.getChatHistory().some(e=>/account limit/.test(e.text)));
 await wait(5500);assert.equal(made.length,n,'no reconnect');
});
