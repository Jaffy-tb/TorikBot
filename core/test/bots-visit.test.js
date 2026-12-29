const {test}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');
// rc.125: a bot that a plugin logs on for one trip, and that nothing else logs on.
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const d=new DatabaseSync(':memory:');d.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
stub('../src/database/database',{prepare:s=>d.prepare(s),exec:s=>d.exec(s),settingsVersion:0});stub('../src/utils/logger',{log(){}});
stub('../src/config/settings',{username:'Torik',auth:'offline',autoStart:false,host:'127.0.0.1',port:25565,version:'auto',authFolder:'/tmp/torik-auth-visit-test',storageMinY:-64});
const bots=require('../src/bot/bots');
const first=bots.list()[0].id,second=bots.add({name:'Second',username:'Second',auth:'offline'}).id,calls=[];
for(const id of [first,second]){const s=bots.get(id);let on=false;s.start=()=>{on=true;calls.push(`${id} on`);};s.stop=()=>{on=false;calls.push(`${id} off`);};const get=s.getState;s.getState=()=>({...get(),enabled:on});}
bots.update(second,{autoStart:false});bots.setStaggerRange?.({min:0,max:0});
test('a trip logs the bot on and off and leaves no Log in switch on behind it',()=>{
 bots.visit(second,true);bots.visit(second,true);assert.deepEqual(calls,[`${second} on`]);assert.equal(!!bots.get(second).account.autoStart,false);
 bots.update(second,{autoStart:true});bots.visit(second,false);assert.equal(!!bots.get(second).account.autoStart,true);
 bots.visit(second,false,{forGood:true});assert.equal(!!bots.get(second).account.autoStart,false);assert.throws(()=>bots.visit(999,true),/No such bot/);
});
test('"Log in all" and the start of the program pass a parked bot by; its own switch still works',async()=>{
 calls.length=0;let parked=true;bots.addStayOut(id=>parked&&id===second);
 await bots.setLoginMany(null,true);assert.deepEqual(calls,[`${first} on`]);assert.equal(!!bots.get(second).account.autoStart,false);
 bots.setLogin(second,true);assert.deepEqual(calls,[`${first} on`,`${second} on`]);
 calls.length=0;await bots.setLoginMany(null,false);assert.equal(calls.length,2,'all can be logged off');
});
