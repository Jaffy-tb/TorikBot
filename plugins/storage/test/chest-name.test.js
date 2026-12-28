require('./helpers/host');const test = require('node:test');
const assert = require('node:assert/strict');
const { readChestName, namedRole } = require('../src/storage/chest-name');
test('server titles decode from plain text, JSON, and modern network NBT',()=>{
 assert.equal(readChestName('Dump 01'),'Dump 01');
 assert.equal(readChestName('{"text":"Drop-Off","extra":[{"text":" 02"}]}'),'Drop-Off 02');
 assert.equal(readChestName({type:'compound',value:{text:{type:'string',value:'Dump Chest 3'}}}),'Dump Chest 3');
 assert.equal(readChestName({type:'compound',value:{text:{type:'string',value:'Dump'},extra:{type:'list',value:{type:'compound',value:[{text:{type:'string',value:' 04'}}]}}}}),'Dump 04');
 assert.equal(readChestName('§aDump 01'),'Dump 01');
});
test('default and unknown titles are handled differently',()=>{
 assert.equal(readChestName({translate:'container.chestDouble'}),null);
 assert.equal(readChestName('Chest'),null);
 assert.equal(readChestName(undefined),undefined);
 assert.equal(readChestName({unexpected:true}),undefined);
});
test('named roles are narrow and case insensitive',()=>{
 for(const name of ['Dump','dump chest','DUMP 01','Drop-Off 02','dropoff','Drop Off #3','Dump Chest 4'])assert.equal(namedRole(name),'dropoff',name);
 for(const name of ['Bring-To','Bring To 01','bringto'])assert.equal(namedRole(name),'bringto',name);
 for(const name of ['Dump supplies','Diamonds','Not a Dump','Chest','',null,'Drop-off materials'])assert.equal(namedRole(name),null,name);
});
