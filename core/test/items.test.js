const test=require('node:test'),assert=require('node:assert/strict');
const items=require('../src/shared/items');
const S='../../plugins/storage/src/storage/';
const {describeItem}=require(S+'item-identity'),shulkers=require(S+'shulker-boxes'),{stackSize}=require(S+'stack-size');
const registry=require('prismarine-registry')('1.21.4'),Item=require('prismarine-item')(registry);
const make=(name,count,components=[])=>{const i=new Item(registry.itemsByName[name].id,count);i.components=components;i.componentMap=new Map(components.map(c=>[c.type,c]));return i;};
const sword=make('diamond_sword',1,[{type:'damage',data:12},{type:'enchantments',data:{enchantments:[{id:32,level:5},{id:39,level:3}],showInTooltip:true}},{type:'custom_name',data:{type:'string',value:'§cEdge'}},{type:'lore',data:[{type:'string',value:'old'}]}]);
const box=make('shulker_box',1,[{type:'container',data:{contents:[Item.toNotch(make('diamond',64)),Item.toNotch(make('bread',3))]}}]);
test('an item is described like in the storage list: one fingerprint everywhere',()=>{
 for(const i of [make('diamond',5),make('ender_pearl',3),sword,box,make('enchanted_book',1,[{type:'stored_enchantments',data:{enchantments:[{id:5,level:1}],showInTooltip:true}}])]){
  const a=items.describe(i,registry),b=describeItem(i,registry);
  assert.equal(a.fingerprint,b.fingerprint,i.name);assert.deepEqual(a.enchants,b.enchants);assert.equal(a.displayName,b.displayName);assert.deepEqual(a.lore,b.lore);
  assert.equal(items.fingerprint(i,registry),b.fingerprint);assert.equal(items.isShulker(i),shulkers.isShulker(i));assert.equal(a.stackSize,stackSize(i,registry));
 }
});
test('what lies in a shulker box',()=>{
 const got=items.inside(box,registry).map(x=>[x.desc.name,x.desc.count]);assert.deepEqual(got,[['diamond',64],['bread',3]]);
 assert.equal(items.inside(box,registry)[0].desc.fingerprint,items.fingerprint(make('diamond',1),registry));
});
