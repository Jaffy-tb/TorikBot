const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('node:events');
const autoLogin=require('../src/bot/auto-login');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function fakeBot(){const b=new EventEmitter();b.sent=[];b.clicks=[];b.currentWindow=null;b.chat=t=>b.sent.push(t);b.clickWindow=async s=>{b.clicks.push(s);};return b;}
const logs=[];const log=(l,t)=>logs.push(t);
test('new account: sends /register pw pw once, then reports registered',async()=>{
 let reg=0,auth=0;const bot=fakeBot();autoLogin.install(bot,{loginPassword:'Secr3t',needsRegister:true},log,{onRegistered:()=>reg++,onAuthenticated:()=>auth++});
 bot.emit('login');bot.emit('messagestr','Please register with /register <password> <password>');await wait(3300);
 assert.deepEqual(bot.sent,['/register Secr3t Secr3t']);
 bot.emit('messagestr','Successfully registered!');bot.emit('messagestr','Successfully registered!');assert.equal(reg,1);assert.equal(auth,0);
 assert.ok(!logs.some(l=>l.includes('Secr3t')));
});
test('login prompt on join means the account exists: logs in instead',async()=>{
 let already=0,auth=0;const bot=fakeBot();autoLogin.install(bot,{loginPassword:'Secr3t',needsRegister:true},log,{onAlreadyRegistered:()=>already++,onAuthenticated:()=>auth++});
 bot.emit('login');bot.emit('messagestr','Please log in with /login <password>');await wait(3300);
 assert.deepEqual(bot.sent,['/login Secr3t']);assert.equal(already,1);bot.emit('messagestr','Successfully logged in!');assert.equal(auth,1);
});
test('account limit: reports "limit" and never sends anything else',async()=>{
 const fails=[];const bot=fakeBot();autoLogin.install(bot,{loginPassword:'Secr3t',needsRegister:true},log,{onFailed:k=>fails.push(k)});
 bot.emit('login');await wait(3300);bot.emit('messagestr','You have exceeded the maximum number of registrations for your connection!');
 assert.deepEqual(fails,['limit']);await wait(100);assert.equal(bot.sent.length,1);
 assert.ok(autoLogin.ACCOUNT_LIMIT.test('Too many accounts registered from this IP'));
});
test('register menu button is clicked when registering',async()=>{
 const bot=fakeBot();autoLogin.install(bot,{loginPassword:'Secr3t',needsRegister:true},log);bot.emit('login');
 const win={inventoryStart:27,slots:Object.assign(Array(63).fill(null),{11:{name:'lime_wool',displayName:'Lime Wool',customName:JSON.stringify({text:'Register'})}})};
 bot.currentWindow=win;bot.emit('windowOpen',win);await wait(700);assert.deepEqual(bot.clicks,[11]);
});
test('random usernames: 8-16 chars, a capital, a digit, Minecraft-safe',()=>{
 process.env.DB_PATH=process.env.DB_PATH||require('path').join(require('os').tmpdir(),'newacct-'+process.pid+'.db');
 const {randomUsername}=require('../src/bot/bots');
 for(let i=0;i<5000;i++){const n=randomUsername();assert.match(n,/^[A-Za-z0-9_]{8,16}$/,n);assert.match(n,/[A-Z]/);assert.match(n,/\d/);}
});
test('account-limit wording variants',()=>{
 for(const t of ['There are too many accounts logged in from your IP','Max number of accounts per IP reached','You have too many alts connected on this IP','Your IP has already registered 3 accounts'])assert.ok(autoLogin.ACCOUNT_LIMIT.test(t),t);
 for(const t of ['Successfully registered!','Welcome back','Please register with /register <password> <password>'])assert.ok(!autoLogin.ACCOUNT_LIMIT.test(t),t);
});
