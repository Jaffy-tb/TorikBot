const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const Database=require('better-sqlite3');const {create,newer}=require('../src/plugins/library');
const build=require('../../packaging/plugin-library').build;
const root=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'library-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
function plugin(dir,name,version,torikbot={}){const d=path.join(dir,name);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'index.js'),`module.exports={name:"${name}",apiVersion:1,init(){}};`);
 fs.writeFileSync(path.join(d,'package.json'),JSON.stringify({name,version,description:name,torikbot:{title:name,...torikbot}}));}
function setup(t,{word,version='1.0.0'}={}){const r=root(t),src=path.join(r,'src'),dir=path.join(r,'library'),pluginsDir=path.join(r,'plugins'),choiceFile=path.join(r,'plugins-choice.txt');
 plugin(src,'anvil',version);plugin(src,'kits',version,{needs:['anvil']});build(dir,src);fs.mkdirSync(pluginsDir);if(word)fs.writeFileSync(choiceFile,word);
 const db=new Database(':memory:');db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
 const open=()=>create({db,dir,pluginsDir,choiceFile});return {src,dir,pluginsDir,open,have:()=>fs.readdirSync(pluginsDir).filter(n=>!n.startsWith('.')).sort()};}
test('a new install starts with all plugins, or with none when that was picked',t=>{
 const a=setup(t);a.open().sync();assert.deepEqual(a.have(),['anvil','kits']);
 const n=setup(t,{word:'none\r\n'});n.open().sync();assert.deepEqual(n.have(),[]);
});
test('plugins already there win over "none": an update never empties an install',t=>{
 const s=setup(t,{word:'none'});plugin(s.pluginsDir,'anvil','0.9.0');const r=s.open().sync();
 assert.equal(r.choice,'all');assert.deepEqual(r.updated,['anvil']);assert.deepEqual(s.have(),['anvil','kits']);
});
test('adding one brings what it needs; removing one waits for the next start and stays removed',t=>{
 const s=setup(t,{word:'none'});const l=s.open();l.sync();
 assert.deepEqual(l.add('kits'),['anvil','kits']);assert.throws(()=>l.remove('anvil'),/kits can't work without it/);
 l.remove('kits');l.remove('anvil');assert.deepEqual(s.have(),['anvil','kits']);l.keep('anvil');
 s.open().sync();assert.deepEqual(s.have(),['anvil']);s.open().sync();assert.deepEqual(s.have(),['anvil']);
});
test('a plugin removed from a full install does not come back',t=>{
 const s=setup(t);const l=s.open();l.sync();l.remove('kits');s.open().sync();s.open().sync();assert.deepEqual(s.have(),['anvil']);
});
test('a damaged zip is refused, and only untouched zips count as the ones that came along',t=>{
 const s=setup(t,{word:'none'});const l=s.open();l.sync();const file=path.join(s.dir,l.entry('anvil').file),zip=fs.readFileSync(file);
 assert.equal(l.official(zip),true);zip[zip.length-30]^=1;assert.equal(l.official(zip),false);fs.writeFileSync(file,zip);
 assert.throws(()=>l.add('anvil'),/checksum/);assert.deepEqual(s.have(),[]);
});
test('without a library folder nothing changes',t=>{
 const s=setup(t);fs.rmSync(s.dir,{recursive:true});const l=s.open();assert.equal(l.available,false);l.sync();assert.deepEqual(s.have(),[]);
});
test('versions compare by number',()=>{assert.equal(newer('1.10.0','1.9.0'),true);assert.equal(newer('1.9.0','1.9.0'),false);assert.equal(newer('1.2.0','1.10.0'),false);});
test('a version before the release: a later one is newer, and the release is newer than all of them',()=>{
 for(const [a,b] of [['1.9.0-beta.4','1.9.0-beta.3'],['1.9.0-beta.10','1.9.0-beta.9'],['1.9.0-rc.1','1.9.0-beta.9'],['1.9.0','1.9.0-beta.4'],['1.9.1-beta.1','1.9.0'],['1.9.0-mine.1','1.9.0-rc.2']]){assert.equal(newer(a,b),true,`${a} > ${b}`);assert.equal(newer(b,a),false,`${b} > ${a}`);}
 // Somebody's own copy isn't replaced by the same version, and is by the next one.
 assert.equal(newer('1.9.0','1.9.0-mine.1'),false);assert.equal(newer('1.9.0-mine.2','1.9.0-mine.1'),false);assert.equal(newer('1.9.1','1.9.0-mine.1'),true);assert.equal(newer('1.0.0',null),true);
});
