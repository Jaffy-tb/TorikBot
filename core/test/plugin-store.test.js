const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const Database=require('better-sqlite3');
const {check,atLeast}=require('../src/plugins/store'),store=require('../src/plugins/store'),library=require('../src/plugins/library'),offers=require('../src/plugins/offers'),{installZip,putAside,waitingVersion,installWaiting}=require('../src/plugins/install');
const build=require('../../packaging/plugin-library').build,{catalog,publishable,sign}=require('../../packaging/store/build');
const pair=()=>{const k=crypto.generateKeyPairSync('ed25519');return {pem:k.privateKey.export({type:'pkcs8',format:'pem'}),pub:k.publicKey.export({type:'spki',format:'der'}).toString('base64')};};
const good=pair(),other=pair(),TEXTS={minCore:'1.0.0-rc.10',minApp:'1.2.1',groups:['Jobs'],plugins:{}};
const text=(more={})=>({group:'Jobs',summary:'s',about:'a',...more});
function plugin(dir,name,version,torikbot={},more={}){const d=path.join(dir,name);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'index.js'),`module.exports={name:"${name}",apiVersion:1,init(){}};`);
 fs.writeFileSync(path.join(d,'package.json'),JSON.stringify({name,version,description:name,torikbot:{title:name,...torikbot},...more}));}
// A website with anvil, kits (needs anvil, recommends storage) and storage in version 1.1.0; the program came with anvil and kits 1.0.0.
async function setup(t,{texts={},key=good,core='1.0.0-rc.20'}={}){
 const r=fs.mkdtempSync(path.join(os.tmpdir(),'store-'));t.after(()=>fs.rmSync(r,{recursive:true,force:true}));
 const src=path.join(r,'src'),site=path.join(r,'site'),dir=path.join(r,'library'),pluginsDir=path.join(r,'plugins'),asked=[];fs.mkdirSync(pluginsDir);
 plugin(src,'anvil','1.0.0');plugin(src,'kits','1.0.0',{needs:['anvil']});build(dir,src);
 plugin(src,'anvil','1.1.0');plugin(src,'kits','1.1.0',{needs:['anvil']});plugin(src,'storage','1.1.0');
 const T={...TEXTS,plugins:{anvil:text(texts.anvil),kits:text({needs:{anvil:'uses it'},recommends:{storage:'finds things'},...texts.kits}),storage:text(texts.storage)}};
 const publish=(made=1e12,edit=x=>x)=>{const ps=build(site,src).map(p=>({...p,size:fs.statSync(path.join(site,p.file)).size}));fs.writeFileSync(path.join(site,'plugins.json'),JSON.stringify(sign(edit(catalog(ps,T,made)),key.pem)));};
 publish();
 const server=http.createServer((q,a)=>{asked.push(q);const f=path.join(site,path.basename(q.url));if(!fs.existsSync(f)){a.statusCode=404;return a.end();}a.end(fs.readFileSync(f));});
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));t.after(()=>server.close());
 const db=new Database(':memory:');db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');fs.writeFileSync(path.join(r,'c.txt'),'none');
 const url=`http://127.0.0.1:${server.address().port}/api/v1/plugins/torikbot`,added=[];
 const lib=library.create({db,dir,pluginsDir,choiceFile:path.join(r,'c.txt')});lib.sync();
 const open=()=>{const s=store.create({url,keys:[good.pub],db});return {s,o:offers.create({library:lib,store:s,core,put:(z,e)=>installZip(z,pluginsDir,{expect:e,complete:true}),putAside:(z,e)=>putAside(z,pluginsDir,{expect:e,complete:true}),waiting:n=>waitingVersion(pluginsDir,n),onAdded:n=>added.push(n)})};};
 const have=()=>Object.fromEntries(fs.readdirSync(pluginsDir).filter(n=>!n.startsWith('.')).sort().map(n=>[n,JSON.parse(fs.readFileSync(path.join(pluginsDir,n,'package.json'))).version]));
 return {src,site,pluginsDir,db,url,lib,asked,added,open,have,publish};
}
test('the website\'s newer version comes with what it needs; what is recommended is only named',async t=>{
 const x=await setup(t),{s,o}=x.open();await s.refresh();
 const kits=o.list().find(p=>p.name==='kits');assert.deepEqual([kits.version,kits.online,kits.installed],['1.1.0',true,null]);
 assert.deepEqual(kits.needs,[{name:'anvil',title:'anvil',why:'uses it'}]);assert.deepEqual(kits.recommends,[{name:'storage',title:'storage',why:'finds things'}]);
 assert.deepEqual(await o.install(['kits']),{added:['anvil','kits'],updated:[]});assert.deepEqual(x.have(),{anvil:'1.1.0',kits:'1.1.0'});assert.deepEqual(x.added,['anvil','kits']);
 await o.install(['storage']);assert.deepEqual(x.have(),{anvil:'1.1.0',kits:'1.1.0',storage:'1.1.0'});
});
test('without the website the plugins that came along still work, and are updated later',async t=>{
 const x=await setup(t);fs.renameSync(path.join(x.site,'plugins.json'),path.join(x.site,'away'));
 const {s,o}=x.open();await s.refresh();assert.match(s.status().error,/no such file/);assert.deepEqual(o.list().map(p=>p.name),['anvil','kits']);
 await o.install(['kits']);assert.deepEqual(x.have(),{anvil:'1.0.0',kits:'1.0.0'});
 fs.renameSync(path.join(x.site,'away'),path.join(x.site,'plugins.json'));await s.refresh();assert.equal(o.list().filter(p=>p.update).length,0,'asks again only after a while');
 await s.refresh({force:true});assert.deepEqual(o.list().filter(p=>p.update).map(p=>p.name),['anvil','kits']);x.added.length=0;
 assert.deepEqual(await o.install(['kits']),{added:[],updated:['kits']});assert.deepEqual(x.have(),{anvil:'1.0.0',kits:'1.0.0'},'the running copy stays until the restart');
 const k=o.list().find(p=>p.name==='kits');assert.deepEqual([k.installed,k.waiting,k.update],['1.0.0','1.1.0',false]);assert.deepEqual(await o.install(['kits']),{added:[],updated:[]});
 fs.writeFileSync(path.join(x.pluginsDir,'.next-anvil.zip'),'broken');assert.deepEqual(installWaiting(x.pluginsDir),['kits']);x.lib.sync();assert.deepEqual(x.have(),{anvil:'1.0.0',kits:'1.1.0'});assert.deepEqual(fs.readdirSync(x.pluginsDir).sort(),['anvil','kits']);assert.deepEqual(x.added,[],'an update leaves a switched-off plugin off');
});
test('when the website is gone, a plugin it had newer still comes from the program',async t=>{
 const x=await setup(t),{s,o}=x.open();await s.refresh();fs.renameSync(path.join(x.site,'plugins.json'),path.join(x.site,'away'));await s.refresh({force:true});
 assert.equal(s.list.plugins.length,3);assert.deepEqual(o.list().map(p=>[p.name,p.version]),[['anvil','1.0.0'],['kits','1.0.0'],['storage','1.1.0']]);await o.install(['anvil']);assert.deepEqual(x.have(),{anvil:'1.0.0'});
});
test('a list with a wrong signature, or for something else, is not used',async t=>{
 const x=await setup(t,{key:other}),{s,o}=x.open();await s.refresh();assert.match(s.status().error,/signature/);assert.equal(s.list,null);await assert.rejects(o.install(['storage']),/no plugin called/);
 const body=Buffer.from(JSON.stringify({app:'torikbot',version:'9.9.9'}));assert.throws(()=>check({catalog:body.toString('base64'),signature:crypto.sign(null,body,good.pem).toString('base64')},[good.pub]),/not a list/);
});
test('an app update can\'t be passed off as a list, nor a list as an app update',()=>{
 const updates=require('../../packaging/windows/window/updates'),signed=sign({kind:'torikbot-plugins',serial:1,plugins:[]},good.pem);assert.equal(check(signed,[good.pub]).serial,1);
 assert.throws(()=>updates.check({update:signed.catalog,signature:signed.signature},{app:'torikbot',name:'TorikBot',keys:[good.pub]}),/another program/);
});
test('an older list is refused, also after a restart',async t=>{
 const x=await setup(t);await x.open().s.refresh();x.publish(9e11);const {s}=x.open();await s.refresh();assert.match(s.status().error,/older/);assert.equal(s.list.serial,1e9);
});
test('a changed zip changes nothing, not even the plugins before it',async t=>{
 const x=await setup(t),{s,o}=x.open();await s.refresh();const f=path.join(x.site,'kits-1.1.0.zip'),z=fs.readFileSync(f);z[40]^=1;fs.writeFileSync(f,z);
 await assert.rejects(o.install(['kits']),/checksum.*Nothing was changed/);assert.deepEqual(x.have(),{});
 fs.writeFileSync(f,Buffer.concat([z,z]));await assert.rejects(o.install(['kits']),/larger/);
});
test('a version for a newer TorikBot is named, and the one that came along is used',async t=>{
 const x=await setup(t,{texts:{anvil:{minCore:'1.0.0-rc.21',minApp:'1.3.0'},storage:{minCore:'1.0.0',minApp:'1.4.0'}}}),{s,o}=x.open();await s.refresh();
 const of=n=>o.list().find(p=>p.name===n);assert.deepEqual([of('anvil').version,of('anvil').blocked],['1.0.0','1.3.0']);assert.deepEqual([of('storage').version,of('storage').blocked],[null,'1.4.0']);
 await assert.rejects(o.install(['storage']),/needs TorikBot 1.4.0 or newer/);await o.install(['anvil']);assert.deepEqual(x.have(),{anvil:'1.0.0'});
});
test('a plugin that waits to be removed is kept when it is asked for, also as something another one needs',async t=>{
 const x=await setup(t),{s,o}=x.open();await s.refresh();await o.install(['anvil']);x.lib.remove('anvil');assert.equal(o.list().find(p=>p.name==='anvil').removing,true);
 await o.install(['kits']);assert.equal(x.lib.removing('anvil'),false);x.lib.remove('kits');x.lib.sync();assert.deepEqual(x.have(),{anvil:'1.1.0'});
});
test('a plugin only the website has can be removed, and the program\'s older one doesn\'t replace a newer one',async t=>{
 const x=await setup(t),{s,o}=x.open();await s.refresh();await o.install(['storage','anvil']);x.lib.sync();assert.deepEqual(x.have(),{anvil:'1.1.0',storage:'1.1.0'});
 x.lib.remove('storage');x.lib.sync();assert.deepEqual(x.have(),{anvil:'1.1.0'});
});
test('a zip that holds something else, or needs a missing package, is refused before anything is replaced',t=>{
 const r=fs.mkdtempSync(path.join(os.tmpdir(),'store-'));t.after(()=>fs.rmSync(r,{recursive:true,force:true}));const src=path.join(r,'s'),to=path.join(r,'p');
 plugin(src,'anvil','1.0.0',{},{dependencies:{'no-such-package':'1'}});const [p]=build(path.join(r,'o'),src),zip=fs.readFileSync(path.join(r,'o',p.file));
 assert.throws(()=>installZip(zip,to,{expect:{name:'anvil',version:'1.0.1'}}),/holds anvil 1.0.0, not anvil 1.0.1/);
 assert.throws(()=>installZip(zip,to,{complete:true}),/needs a newer TorikBot/);assert.equal(fs.existsSync(to),false);
 assert.deepEqual(installZip(zip,to).missingPackages,['no-such-package']);
});
test('requests say nothing about this computer, and nothing is asked when the store is off',async t=>{
 const x=await setup(t),{s}=x.open();await s.refresh();assert.deepEqual(Object.keys(x.asked[0].headers).sort(),['connection','host','user-agent']);assert.equal(x.asked[0].headers['user-agent'],'TorikBot');assert.equal(x.asked[0].url,'/api/v1/plugins/torikbot/plugins.json');
 const off=store.create({db:x.db,keys:[good.pub],fetch:()=>assert.fail('asked')});await off.refresh({force:true});assert.equal(off.on,false);assert.equal(off.list,null);
 const plain=store.create({url:'http://example.com/x',keys:[good.pub],db:x.db});await plain.refresh({force:true});assert.match(plain.status().error,/https/);
});
test('an edition only gets plugins from its own address, and Docker only when somebody asks for it',()=>{
 const e=require('../../packaging/windows/window/edition.json'),read=f=>fs.readFileSync(path.join(__dirname,'../..',f),'utf8');
 if(e.pluginStore)assert.equal(e.pluginStore,`https://www.toriknet.workers.dev/api/v1/plugins/${e.app}`);
 for(const f of ['docker-compose.yml','env.example'])assert.doesNotMatch(read(f),/^\s*TORIKBOT_PLUGIN_STORE/m,f);
});
test('versions of the core compare by number',()=>{for(const [a,b,r] of [['1.0.0-rc.117','1.0.0-rc.117',true],['1.0.0-rc.99','1.0.0-rc.117',false],['1.0.0','1.0.0-rc.117',true],['1.0.0-rc.200','1.0.0',false],['1.1.0-rc.1','1.0.0',true],['','1.0.0',false]])assert.equal(atLeast(a,b),r,`${a} ${b}`);});
test('every plugin of this program has texts, and only names plugins that exist',{skip:!require('../../packaging/windows/window/edition.json').pluginStore&&'this edition publishes no plugins'},()=>{
 const r=fs.mkdtempSync(path.join(os.tmpdir(),'store-'));try{const ps=build(r).map(p=>({...p,size:1})),texts=JSON.parse(fs.readFileSync(path.join(__dirname,'../../packaging/store/plugins.json'),'utf8'));
  const words=['blue parrot'],c=publishable(catalog(ps,texts),words);const bad=f=>{const x=structuredClone(c);f(x.plugins[0],x);assert.throws(()=>publishable(x,words));};bad(p=>{p.group='Other';});bad(p=>{p.about='';});bad(p=>{p.recommends=[{name:'gone',title:'Gone',why:'x'}];});bad(p=>{p.summary='Works with a Blue Parrot.';});const near=structuredClone(c);near.plugins[0].summary='Blue parrots';assert.ok(publishable(near,words));assert.equal(c.plugins.length,ps.length);assert.ok(ps.find(p=>p.name==='storage').recommends.length);assert.throws(()=>catalog([...ps,{...ps[0],name:'secret'}],texts),/secret has no texts/);}finally{fs.rmSync(r,{recursive:true,force:true});}
});
