const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('node:events');
const autoLogin=require('../src/bot/auto-login');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function fakeBot(){const b=new EventEmitter();b.sent=[];b.clicks=[];b.currentWindow=null;b.chat=t=>b.sent.push(t);b.clickWindow=async s=>{b.clicks.push(s);};return b;}
const menu=label=>({type:'minecraft:generic_9x3',inventoryStart:27,slots:Object.assign(Array(63).fill(null),{13:{name:'lime_wool',displayName:'Lime Wool',customName:JSON.stringify({text:label})}})});
const logs=[];const log=(l,t)=>logs.push(t);
test('clicks the login button, then sends /login {password} exactly once',async()=>{
 let confirmed=0;const bot=fakeBot();autoLogin.install(bot,{loginPassword:'pw1x'},log,{onAuthenticated:()=>confirmed++});bot.emit('login');
 const win=menu('§aLogin');bot.currentWindow=win;bot.emit('windowOpen',win);await wait(700);bot.currentWindow=null;
 assert.deepEqual(bot.clicks,[13]);await wait(1200);assert.deepEqual(bot.sent,['/login pw1x']);
 bot.emit('windowOpen',win);await wait(3500);assert.deepEqual(bot.sent,['/login pw1x'],'never sent twice');
 bot.emit('messagestr','Successfully logged in!');bot.emit('messagestr','Successfully logged in!');assert.equal(confirmed,1);
 assert.ok(!logs.some(l=>l.includes('pw1x')),'password never logged');
});
test('without a menu it sends after a short wait; custom command and button text',async()=>{
 const bot=fakeBot();autoLogin.install(bot,{loginPassword:'pw2x',loginButton:'Chat',loginCommand:'/l {password}'},log);bot.emit('login');
 await wait(3300);assert.deepEqual(bot.sent,['/l pw2x']);assert.deepEqual(bot.clicks,[]);
});
test('a wrong password stops it and reports failure; nothing is retried',async()=>{
 let failed=0;const bot=fakeBot();autoLogin.install(bot,{loginPassword:'pw3x'},log,{onFailed:()=>failed++});bot.emit('login');await wait(3300);
 bot.emit('messagestr','Wrong password!');assert.equal(failed,1);await wait(200);assert.equal(bot.sent.length,1);
});
test('disconnecting clears pending timers; nothing is sent afterwards',async()=>{
 const bot=fakeBot();autoLogin.install(bot,{loginPassword:'pw4x'},log);bot.emit('login');bot.emit('end');await wait(3300);assert.deepEqual(bot.sent,[]);
});
test('no password: nothing to do; redactor hides the password',()=>{
 assert.equal(autoLogin.install(fakeBot(),{loginPassword:''},log),null);
 assert.equal(autoLogin.redactor('hunter2')('typed /login hunter2 ok'),'typed /login [password] ok');
});
