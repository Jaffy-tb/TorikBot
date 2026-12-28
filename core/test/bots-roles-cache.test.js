const {test,mock}=require('node:test');const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');
// rc.85: roles are worked out once and kept until something that can change them happens.
function stub(name,exports){const id=require.resolve(name);require.cache[id]={id,filename:id,loaded:true,exports};}
const d=new DatabaseSync(':memory:');d.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
let version=0;
stub('../src/database/database',{prepare:s=>d.prepare(s),exec:s=>d.exec(s),get settingsVersion(){return version;}});stub('../src/utils/logger',{log(){}});
stub('../src/config/settings',{username:'Torik',auth:'offline',autoStart:false,host:'127.0.0.1',port:25565,version:'auto',authFolder:'/tmp/torik-auth-roles-test',storageMinY:-64});
const bots=require('../src/bot/bots');

test('roles are asked once, not on every list(); a settings write, rolesChanged() or 1 s asks again',()=>{
 let calls=0;const off=bots.addRoleProvider(()=>{calls++;return 'fishing';});
 const n=bots.list().length;assert.ok(n>=1);
 for(let i=0;i<5;i++)assert.deepEqual(bots.list()[0].roles,['storage','fishing']);
 assert.equal(calls,n,'one question per bot for six lists');
 version++;bots.list();assert.equal(calls,2*n,'a settings write shows at once');
 bots.rolesChanged();bots.list();assert.equal(calls,3*n,'rolesChanged() shows at once');
 mock.timers.enable({apis:['Date'],now:Date.now()});
 try{bots.list();assert.equal(calls,3*n);mock.timers.tick(1001);bots.list();assert.equal(calls,4*n,'never older than 1 s');}
 finally{mock.timers.reset();}
 off();assert.deepEqual(bots.list()[0].roles,['storage'],'a removed provider is gone at once');
});
test('a caller changing the roles it got changes nothing for the next caller',()=>{
 const off=bots.addRoleProvider(()=>'fishing');
 const r=bots.list()[0].roles;r.push('junk');
 assert.deepEqual(bots.list()[0].roles,['storage','fishing']);
 off();
});
test('a provider that changes its answer and says so shows at once',()=>{
 let on=false;const off=bots.addRoleProvider(()=>on?'anvil':null);
 assert.deepEqual(bots.list()[0].roles,['storage']);
 on=true;bots.rolesChanged();assert.deepEqual(bots.list()[0].roles,['storage','anvil']);
 off();
});

test('rc.89: a bot state is built only when read, once per entry, and reads the same to every caller',()=>{
 const s0=bots.list()[0], session=bots.get(s0.id), orig=session.getState; let built=0;
 session.getState=function(){built++;return orig.apply(this,arguments);};
 try{
  const l=bots.list();assert.equal(built,0,'listing builds no state');
  const hit=l.find(b=>b.id===s0.id);assert.equal(built,0,'finding by id builds no state');
  const st=hit.state;assert.equal(built,1);assert.equal(hit.state,st,'the same object on the next read');assert.equal(built,1);
  assert.equal(st.status,orig.call(session).status);
  assert.deepEqual(Object.keys(hit),[...Object.keys(hit).filter(k=>k!=='state'),'state'],'state is still the last key');
  const json=JSON.parse(JSON.stringify(bots.list()));assert.ok(json.every(b=>b.state&&typeof b.state.status==='string'),'JSON has every state');
  const copy={...bots.list()[0]};assert.equal(typeof copy.state.status,'string','a spread copies the state');
  const e=bots.list()[0];e.state={status:'x'};assert.equal(e.state.status,'x','assigning works');
  assert.deepEqual(bots.list()[0].state,orig.call(session),'deep-equal sees the state');
 }finally{session.getState=orig;}
});

test('rc.90: core_role_cache off asks the providers on every list(); core_lazy_state off builds every state at once',()=>{
 const sw=require('../src/utils/core-switches');
 let calls=0;const off=bots.addRoleProvider(()=>{calls++;return 'fishing';});
 const s0=bots.list()[0],session=bots.get(s0.id),orig=session.getState;let built=0;
 session.getState=function(){built++;return orig.apply(this,arguments);};
 try{
  const n=bots.list().length;calls=0;
  sw.on.roleCache=false;
  for(let i=0;i<3;i++)assert.deepEqual(bots.list()[0].roles,['storage','fishing']);
  assert.equal(calls,3*n,'asked every time');
  sw.on.roleCache=true;calls=0;bots.rolesChanged();bots.list();bots.list();assert.equal(calls,n,'back on: kept again');
  built=0;sw.on.lazyState=false;
  const l=bots.list();assert.equal(built,1,'built at list time');
  const d=Object.getOwnPropertyDescriptor(l.find(b=>b.id===s0.id),'state');
  assert.equal(typeof d.get,'undefined','a plain value');assert.equal(d.enumerable,true);assert.equal(typeof d.value.status,'string');
  sw.on.lazyState=true;built=0;bots.list();assert.equal(built,0,'back on: built when read');
 }finally{sw.on.roleCache=true;sw.on.lazyState=true;session.getState=orig;off();}
});
