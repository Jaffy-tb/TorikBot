require('./helpers/host');const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createResolver, iconUrl, texturePaths} = require('../src/storage/item-icons');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCioAAAAASUVORK5CYII=', 'base64');
function fixture(t) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mc-icon-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const modern=path.join(root,'26.1'), older=path.join(root,'1.21.8'), overrides=path.join(root,'overrides');
 for(const d of [modern,older,overrides])fs.mkdirSync(d);
 const put=(d,n)=>{const p=path.join(d,n);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,png);return p;};
 const a={version:'26.1',directory:modern,items:{diamond:{texture:'minecraft:items/diamond'},oak_log:{texture:'minecraft:blocks/oak_log'},glass:{texture:'minecraft:missingno'}},blocks:{glass:{texture:'minecraft:blocks/glass'}},getTexture:n=>{throw Error('missing '+n);}};
 const b={version:'1.21.8',directory:older,items:{enchanted_book:{texture:'minecraft:item/enchanted_book'}}};
 const resolver=createResolver({load:v=>v==='26.1'?a:v==='1.21.8'?b:null,version:'26.1',overrideDir:overrides});
 return {root,modern,older,overrides,put,resolver};
}
test('namespaced names, singular/plural mismatch and direct textures resolve',t=>{
 const f=fixture(t);const diamond=f.put(f.modern,'item/diamond.png'),log=f.put(f.modern,'block/oak_log.png'),sword=f.put(f.modern,'textures/items/diamond_sword.png');
 assert.equal(f.resolver.resolve('minecraft:diamond').file,diamond);
 assert.equal(f.resolver.resolve('oak_log').file,log);
 assert.equal(f.resolver.resolve('diamond_sword').file,sword);
});
test('missing item mapping falls back to block mapping and older catalogue',t=>{
 const f=fixture(t);const glass=f.put(f.modern,'block/glass.png'),book=f.put(f.older,'item/enchanted_book.png');
 assert.equal(f.resolver.resolve('glass').file,glass);assert.equal(f.resolver.resolve('enchanted_book').file,book);
 assert.equal(f.resolver.resolve('unknown'),null);
});
test('preferred catalogue and custom variant override win, without affecting other variants',t=>{
 const f=fixture(t);const a='a'.repeat(64),b='b'.repeat(64);const vanilla=f.put(f.modern,'item/diamond.png');f.put(f.older,'item/diamond.png');
 assert.equal(f.resolver.resolve('diamond',a).file,vanilla);
 const custom=f.put(f.overrides,a+'.png');assert.deepEqual(f.resolver.resolve('diamond',a),{file:custom,source:'custom'});
 assert.equal(f.resolver.resolve('diamond',b).file,vanilla);assert.equal(f.resolver.resolve('plugin:unknown',a).file,custom);
 assert.match(iconUrl('minecraft:diamond',a),/minecraft%3Adiamond\?v=20&variant=/);
});
test('reject traversal and symlinks outside root; handle unavailable catalogues',t=>{
 const f=fixture(t);const external=f.put(f.root,'outside.png');fs.symlinkSync(external,path.join(f.overrides,'diamond.png'));
 assert.equal(f.resolver.resolve('diamond'),null);assert.equal(f.resolver.resolve('../outside'),null);
 assert.deepEqual(texturePaths('block/../../outside'),[]);
 assert.equal(createResolver({load:()=>{throw Error('offline')}}).resolve('stone'),null);
});
test('representative texture is marked approximate',t=>{
 const f=fixture(t);const p=f.put(f.modern,'block/oak_planks.png');assert.deepEqual(f.resolver.resolve('chest'),{file:p,source:'approximate'});
});
let actual;try{actual=require('minecraft-assets')}catch{}
test('installed package resolves common item and block textures',{skip:!actual},()=>{
 const r=createResolver({load:actual,version:'26.1'});for(const id of ['diamond','iron_ingot','diamond_sword','enchanted_book','stone','oak_log','glass','cobblestone','bread'])assert.ok(r.resolve(id),id+' should resolve');
});
test('a further picture set fills in what the first ones lack, and only that',t=>{
 const f=fixture(t),newer=path.join(f.root,'26.4');fs.mkdirSync(newer);f.put(f.modern,'item/diamond.png');f.put(newer,'item/diamond.png');const sulfur=f.put(newer,'block/sulfur.png'),sand=f.put(f.modern,'block/sandstone.png');
 const missing=[],look={cmd:{floats:[834],strings:['minecraft:sulfur'],flags:[]}},load=v=>v==='26.1'?{version:v,directory:f.modern,items:{sandstone:{texture:'block/sandstone'}}}:null;
 const before=createResolver({load,version:'26.1',onMissing:n=>missing.push(n)});
 assert.equal(before.resolve('sandstone',null,look).file,sand);assert.deepEqual(missing,['sulfur']);
 const r=createResolver({load,version:'26.1',onMissing:n=>missing.push(n),extra:[null,{version:'26.4',directory:newer,items:{sulfur:{texture:'block/sulfur'}}}]});
 assert.equal(r.resolve('sandstone',null,look).file,sulfur);assert.equal(r.resolve('sandstone').file,sand);assert.match(r.resolve('diamond').file,/26\.1/);assert.equal(missing.length,1);
});
