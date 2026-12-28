require('./helpers/host');const {test}=require('node:test');const assert=require('node:assert/strict');
// the owner's goat horn ("seek") made every chest unreadable on 26.1: window_items with 90 slots,
// the horn in slot 81 as component 61 (instrument) = 06 (plain holder, instrument id 5).
const HEX='1203025a00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001c90a01003d06000000000000000000';
let base;try{base=require.resolve('minecraft-protocol/src/transforms/serializer',{paths:[process.cwd()]});}catch{}
test('the goat horn packet decodes once the instrument fix is applied',{skip:!base&&'minecraft-protocol not installed'},()=>{
 const md=require(require.resolve('minecraft-data',{paths:[base]}));
 const {patchInstrument}=require('../src/bot/protocol-patches');
 const proto=JSON.parse(JSON.stringify(md('26.1').protocol));
 assert.equal(patchInstrument(proto),1);assert.equal(patchInstrument(proto),0);
 const {ProtoDefCompiler}=require(require.resolve('protodef',{paths:[base]})).Compiler;
 const c=new ProtoDefCompiler();c.addTypes(require(require.resolve('minecraft-protocol/src/datatypes/compiler-minecraft',{paths:[base]})));
 c.addProtocol(proto,['play','toClient']);require(require.resolve('prismarine-nbt',{paths:[base]})).addTypesToCompiler('big',c);
 const r=c.compileProtoDefSync().parsePacketBuffer('packet',Buffer.from(HEX,'hex'));
 assert.equal(r.data.name,'window_items');assert.equal(r.data.params.items.length,90);
 assert.equal(r.data.params.items[81].itemId,1353);assert.deepEqual(r.data.params.items[81].components,[{type:'instrument',data:{instrumentId:5}}]);
});
